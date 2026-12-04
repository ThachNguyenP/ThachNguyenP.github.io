---
layout: post
title:  "277. Xây dựng sàn giao dịch (Kiểm thử, hiệu năng & vận hành)."
date:   2026-12-04 15:07:00 +0700
author: thach
categories: [Coding]
tags: [Ruby, Rails, Testing]
image: assets/images/post_277/exchange-operations.png
series: build-exchange
---
Sàn đã chạy được: nạp tiền, đặt lệnh, khớp lệnh, thu phí, đẩy realtime. Câu hỏi cuối cùng: **làm sao biết nó đúng?** Test từng case như bài 4 và bài 5 là cần, nhưng không đủ. Bug về tiền thường nằm ở những tổ hợp mà không ai nghĩ ra để viết test. Bài này dùng 3 công cụ: test bất biến với dữ liệu ngẫu nhiên, task đối soát chạy trên dữ liệu thật, và rate limit. Sau đó đo hiệu năng, và liệt kê những gì còn thiếu để thành một sàn thật.

#### Test bất biến

**Bất biến (invariant)** là điều luôn phải đúng, dù hệ thống đã chạy qua bao nhiêu lệnh. Với sàn của chúng ta:
1. Tổng số dư của mọi người (kể cả tài khoản phí của sàn) đúng bằng tổng tiền đã nạp. Tiền không tự sinh ra, không tự mất đi.
2. Số dư của mỗi account đúng bằng tổng các bút toán trong sổ cái.
3. Tổng tiền đang lock đúng bằng tổng <mark>locked_amount</mark> của các lệnh còn mở.
4. Lệnh đã đóng không còn giữ tiền, lệnh đang mở luôn còn khối lượng.
5. Sổ lệnh trong RAM khớp với DB, và giá mua cao nhất luôn thấp hơn giá bán thấp nhất.

Thay vì nghĩ ra từng case, cho máy bắn ngẫu nhiên vài trăm lệnh đủ loại, rồi kiểm tra cả 5 điều:

```ruby
# spec/services/invariants_spec.rb

require "rails_helper"

# Bắn ngẫu nhiên hàng trăm lệnh rồi kiểm tra những điều luôn phải đúng.
RSpec.describe "exchange invariants" do
  it "never creates or loses money" do
    srand(RSpec.configuration.seed)
    users = Array.new(5) { user_with(btc: 10, usdt: 1_000_000) }

    500.times do
      user = users.sample
      side = %w[buy sell].sample
      quantity = rand(1..5000) * d("0.0001")

      case rand(10)
      when 0..6 # limit, đôi khi là IOC
        place(user, side:, price: rand(59_900..60_100), quantity:, time_in_force: rand(5).zero? ? "ioc" : "gtc")
      when 7 # market
        side == "buy" ? place(user, side:, type: "market", quote_amount: rand(10..20_000)) : place(user, side:, type: "market", quantity:)
      else # hủy một lệnh đang mở
        order = user.orders.where(status: "open").sample
        CancelOrder.call(order) if order
      end
    rescue RuntimeError => e
      raise unless e.message.include?("insufficient")
    ensure
      run_engine if rand(3).zero?
    end
    run_engine

    expect(Trade.count).to be > 50

    [btc, usdt].each do |asset|
      accounts = Account.where(asset:)
      # 1. Tổng tiền trong hệ thống (kể cả phí sàn) đúng bằng tổng tiền đã nạp
      expect(accounts.sum("available + locked")).to eq LedgerEntry.where(kind: "deposit", account: accounts).sum(:amount)

      # 2. Số dư của mỗi tài khoản khớp với tổng các bút toán trong sổ cái
      accounts.each do |account|
        entries = account.ledger_entries.group(:balance).sum(:amount)
        expect([account.available, account.locked]).to eq [entries.fetch("available", 0), entries.fetch("locked", 0)]
      end
    end

    # 3. Tiền đang lock đúng bằng tổng phần lock của các lệnh còn mở
    open_orders = Order.where(status: "open")
    expect(Account.where(asset: usdt).sum(:locked)).to eq open_orders.where(side: "buy").sum(:locked_amount)
    expect(Account.where(asset: btc).sum(:locked)).to eq open_orders.where(side: "sell").sum(:locked_amount)

    # 4. Lệnh đã đóng không còn giữ tiền, lệnh mở luôn còn khối lượng
    expect(Order.where(status: %w[filled cancelled]).where.not(locked_amount: 0)).to be_empty
    expect(open_orders.select { it.remaining_quantity <= 0 }).to be_empty

    # 5. Sổ lệnh trong RAM khớp với DB, và giá mua cao nhất < giá bán thấp nhất
    expect(open_orders.count).to eq engine.book.size
    best_bid, best_ask = engine.book.best("buy")&.price, engine.book.best("sell")&.price
    expect(best_bid).to be < best_ask if best_bid && best_ask
  end
end
```
- Dãy lệnh ngẫu nhiên lấy seed từ RSpec (<mark>srand(RSpec.configuration.seed)</mark>). Khi test fail, chạy lại với <mark>--seed</mark> đó sẽ ra đúng dãy lệnh gây lỗi để debug.
- Engine chỉ được chạy sau một số lệnh ngẫu nhiên (<mark>run_engine if rand(3).zero?</mark>), giống thực tế là nhiều lệnh xếp hàng trước khi worker kịp xử lý.

```sh
for s in 1 2 3 4 5 6 7 8; do bundle exec rspec spec/services/invariants_spec.rb --seed $s; done
```
Cả 8 seed đều pass, mỗi lần khoảng 2.6 giây.

**Test có thật sự bắt được bug không?** Thử cố tình gây bug: trong <mark>Settlement#settle</mark>, quên trừ phí của người mua.
```ruby
# sai: người mua nhận đủ quantity, nhưng sàn vẫn thu phí
@ledger.add(account(buyer.user_id, @base), :available, quantity, :trade, trade)
```
```
Failure/Error: expect(accounts.sum("available + locked")).to eq LedgerEntry...
  expected: 0.5e2
       got: 0.500414866e2
```
Tổng BTC trong hệ thống là 50.0414866 trong khi người dùng chỉ nạp 50. Tiền đã tự sinh ra, và test bắt được ngay. Không test case cụ thể nào ở bài 5 bị fail với bug này, vì chúng chỉ kiểm tra từng con số riêng lẻ.

Cũng cần biết test bất biến **không** bắt được gì. Nếu tính phí sai (thu của người bán nhiều hơn quy định), tiền chỉ chuyển từ người bán sang sàn, tổng vẫn không đổi, test vẫn pass. Bất biến bảo vệ khỏi tiền tự sinh hay mất, còn tính đúng hay sai thì vẫn cần các test cụ thể.

#### Đối soát

Test chạy trên dữ liệu giả. Trên dữ liệu thật, các sàn chạy **đối soát (reconciliation)** định kỳ: kiểm tra lại các bất biến trên toàn bộ database, nếu lệch thì báo động và dừng rút tiền.

```ruby
# lib/tasks/exchange.rake

namespace :exchange do
  desc "Đối soát: kiểm tra số dư khớp với sổ cái và lệnh đang mở"
  task check: :environment do
    ok = true
    report = ->(name, pass) { puts "#{pass ? "OK  " : "FAIL"} #{name}"; ok &&= pass }

    Asset.find_each do |asset|
      accounts = Account.where(asset:)
      deposits = LedgerEntry.where(account: accounts, kind: %w[deposit withdrawal]).sum(:amount)
      report.("#{asset.code}: tổng số dư = tổng nạp - rút", accounts.sum("available + locked") == deposits)

      mismatched = accounts.reject do |a|
        sums = a.ledger_entries.group(:balance).sum(:amount)
        a.available == sums.fetch("available", 0) && a.locked == sums.fetch("locked", 0)
      end
      report.("#{asset.code}: số dư từng tài khoản = tổng bút toán", mismatched.empty?)
    end

    Market.find_each do |market|
      active = market.orders.where(status: %w[pending open])
      report.("#{market.symbol}: tiền lock (USDT) = lock của lệnh mua đang chờ",
              Account.where(asset: market.quote_asset).sum(:locked) == active.where(side: "buy").sum(:locked_amount))
      report.("#{market.symbol}: tiền lock (BTC) = lock của lệnh bán đang chờ",
              Account.where(asset: market.base_asset).sum(:locked) == active.where(side: "sell").sum(:locked_amount))
    end

    abort "reconciliation failed" unless ok
  end
end
```
Khác với test, task này tính cả lệnh <mark>pending</mark>: trên hệ thống đang chạy, luôn có lệnh đã lock tiền nhưng worker chưa xử lý tới.

Chạy sau bài test giết worker ở bài 5 (bot đặt lệnh liên tục, worker bị <mark>kill -9</mark> giữa chừng rồi khởi động lại):
```sh
bin/rails exchange:check
```
```
OK   BTC: tổng số dư = tổng nạp - rút
OK   BTC: số dư từng tài khoản = tổng bút toán
OK   USDT: tổng số dư = tổng nạp - rút
OK   USDT: số dư từng tài khoản = tổng bút toán
OK   BTC_USDT: tiền lock (USDT) = lock của lệnh mua đang chờ
OK   BTC_USDT: tiền lock (BTC) = lock của lệnh bán đang chờ
```
Worker chết giữa chừng mà không lệch một đồng nào. Đó là nhờ mỗi command nằm gọn trong một transaction.

Sàn thật còn đối soát thêm một lớp nữa: tổng số dư trong DB phải khớp với số tiền **thật sự nằm trong ví blockchain và tài khoản ngân hàng** của sàn.

#### Rate limit

Một bot lỗi có thể bắn hàng nghìn lệnh mỗi giây, làm đầy hàng đợi và làm chậm cả sàn. Rails 8 có sẵn <mark>rate_limit</mark>:

```ruby
# app/controllers/orders_controller.rb

class OrdersController < ApplicationController
  before_action :authenticate!

  # Tối đa 10 lệnh mỗi giây cho mỗi người dùng. Bộ đếm lưu trong Redis để dùng chung giữa các process.
  RATE_LIMIT_STORE = ActiveSupport::Cache::RedisCacheStore.new(url: ENV.fetch("REDIS_URL", "redis://localhost:6380/2"))
  rate_limit to: 10, within: 1.second, only: :create, by: -> { current_user.id }, store: RATE_LIMIT_STORE,
             with: -> { render json: { error: "too many requests" }, status: :too_many_requests }

  # ...
end
```
- <mark>by:</mark> giới hạn theo user thay vì theo IP mặc định, vì nhiều người có thể dùng chung một IP.
- <mark>store:</mark> mặc định <mark>rate_limit</mark> dùng cache store của app. Ở development đó là <mark>memory_store</mark>, mỗi process đếm riêng. Chạy nhiều Puma worker hoặc nhiều server thì mỗi nơi có một bộ đếm riêng, người dùng sẽ được gửi gấp nhiều lần giới hạn. Đặt bộ đếm trong Redis thì mọi process dùng chung một con số.

Gửi 13 lệnh liên tiếp:
```
  10 pending
   3 {'error': 'too many requests'}
```

#### Hiệu năng

Đo 2 thứ riêng biệt: engine thuần trong RAM, và cả đường đi có ghi DB.

```ruby
# script/bench_engine.rb
# bin/rails runner script/bench_engine.rb
# Đo tốc độ của riêng matching engine (chỉ RAM, không DB)
def measure
  t = Process.clock_gettime(Process::CLOCK_MONOTONIC)
  yield
  Process.clock_gettime(Process::CLOCK_MONOTONIC) - t
end

N = 200_000
srand(1)
engine = Matching::Engine.new(lot_size: BigDecimal("0.0001"))
orders = Array.new(N) do |i|
  Matching::Incoming.new(id: i, user_id: i, side: i.even? ? "buy" : "sell", ord_type: "limit", time_in_force: "gtc",
                         price: BigDecimal(rand(59_900..60_100)), quantity: BigDecimal(rand(1..100)) / 100)
end

fills = 0
time = measure { orders.each { fills += engine.place(it).fills.size } }
puts "#{N} orders, #{fills} fills in #{time.round(2)}s => #{(N / time).round} orders/s, book size #{engine.book.size}"
```

Script thứ hai (<mark>script/bench_settlement.rb</mark>) đặt sẵn 2000 lệnh qua <mark>PlaceOrder</mark>, rồi đo thời gian <mark>Settlement</mark> xử lý hết hàng đợi, có tắt log SQL. Biến <mark>BATCH</mark> cho phép gom nhiều command vào một transaction.

Kết quả trên MacBook của tôi (Apple Silicon, PostgreSQL chạy trong OrbStack):

| Đo | Kết quả |
|---|---|
| Engine thuần (RAM) | ~355.000 lệnh/giây |
| Engine + ghi DB, mỗi command một transaction | ~350 command/giây |
| Engine + ghi DB, 100 command một transaction | ~410 command/giây |

Engine nhanh hơn phần ghi DB **khoảng 1000 lần**. Gom transaction chỉ nhanh thêm khoảng 17%, nghĩa là thời gian không nằm ở lúc commit, mà ở **số lượng câu query** cho mỗi command: đọc lệnh, đọc maker, tạo trade, cập nhật 6 account, ghi sổ cái, cập nhật lệnh, đánh dấu command. Mỗi câu chỉ tốn vài phần mười mili giây, nhưng cộng lại thành khoảng 3ms cho mỗi lệnh.

350 lệnh mỗi giây là thừa cho một sàn nhỏ. Muốn nhanh hơn nữa thì có vài hướng:
- **Giảm số câu query**: gom các <mark>UPDATE accounts</mark> và <mark>INSERT trades</mark> của cả lô thành một câu, dùng <mark>insert_all</mark> và <mark>upsert_all</mark>.
- **Mỗi market một worker.** Các market độc lập với nhau, nên thêm market là thêm worker, chạy song song được.
- **Giữ toàn bộ trạng thái trong RAM, ghi DB sau.** Đây là cách các sàn lớn làm (tham khảo kiến trúc LMAX). Engine giữ cả sổ lệnh lẫn số dư trong RAM, mỗi command được ghi vào một **journal** (file log chỉ ghi nối thêm) trước khi xử lý. Khi khởi động lại thì đọc lại journal để dựng lại trạng thái. Database chỉ còn là bản sao để truy vấn, được cập nhật bất đồng bộ. Đổi lại, độ phức tạp tăng lên rất nhiều.

#### Nhiều market

Từ đầu series chỉ có một market BTC_USDT. Sàn thật có hàng trăm cặp. Thêm ETH_USDT, SOL_USDT thì có phải sửa kiến trúc không? **Không**, vì ngay từ bài 1 mọi thứ đã được chia theo market:

| Thành phần | Chia theo market thế nào |
|---|---|
| Hàng đợi <mark>engine_commands</mark> | Có cột <mark>market_id</mark>, worker chỉ lấy command của market mình |
| <mark>NOTIFY</mark> | Gửi kèm market id |
| Advisory lock | Theo market id: mỗi market đúng một worker, các market khác nhau chạy song song |
| Sổ lệnh trong RAM, <mark>sequence</mark> | Mỗi worker một bản riêng |
| Kênh WebSocket | <mark>market:BTC_USDT</mark>, <mark>market:ETH_USDT</mark>... |

Chỗ duy nhất các market "đụng" nhau là **số dư**: lệnh mua BTC_USDT và lệnh mua ETH_USDT của cùng một người cùng trừ vào một account USDT. Hai worker có thể cùng cập nhật account đó trong cùng một thời điểm. Điều này an toàn nhờ 2 thứ đã làm ở bài 2: số dư được cộng trừ ngay trong câu <mark>UPDATE</mark> (không đọc rồi ghi lại), và <mark>Ledger</mark> luôn khóa các account theo thứ tự id tăng dần nên 2 transaction không bao giờ deadlock.

Thêm market chỉ là thêm dữ liệu:

```ruby
# db/seeds.rb

eth = Asset.find_or_create_by!(code: "ETH") { it.precision = 8 }
sol = Asset.find_or_create_by!(code: "SOL") { it.precision = 8 }

{
  "BTC_USDT" => [btc, "0.01", "0.0001"],
  "ETH_USDT" => [eth, "0.01", "0.001"],
  "SOL_USDT" => [sol, "0.01", "0.01"]
}.each do |symbol, (base, tick, lot)|
  Market.find_or_create_by!(symbol:) do |m|
    m.base_asset = base
    m.quote_asset = usdt
    m.tick_size = tick
    m.lot_size = lot
    m.min_notional = "5"
  end
end
```

Mỗi market cần một worker. Mở mỗi worker một terminal thì bất tiện, nên viết thêm một task chạy tất cả, kiêm luôn vai trò process manager đơn giản: worker nào chết thì khởi động lại.

```ruby
# lib/tasks/matching.rake

desc "Run one matching worker process per market"
task run_all: :environment do
  $stdout.sync = true
  symbols = Market.order(:id).pluck(:symbol)
  # Mỗi market một process riêng: các market không chờ nhau, một market lỗi không kéo theo market khác
  pids = symbols.to_h { |symbol| [Process.spawn({ "MARKET" => symbol }, "bin/rails", "matching:run"), symbol] }
  puts "started #{symbols.size} workers: #{symbols.join(", ")}"

  stopping = false
  %w[INT TERM].each do |sig|
    Signal.trap(sig) do
      stopping = true
      pids.each_key { Process.kill("TERM", it) rescue nil }
    end
  end

  until pids.empty?
    pid, status = Process.wait2
    symbol = pids.delete(pid)
    next if stopping || symbol.nil?

    # Worker chết (crash-only): khởi động lại sau 1 giây, nó sẽ tự dựng lại sổ lệnh từ DB
    puts "worker #{symbol} exited (#{status.exitstatus || "signal #{status.termsig}"}), restarting"
    sleep 1
    pids[Process.spawn({ "MARKET" => symbol }, "bin/rails", "matching:run")] = symbol
  end
end
```

Tại sao mỗi market một **process** chứ không phải một thread? Ruby có GVL (Global VM Lock): tại một thời điểm chỉ một thread chạy code Ruby. Matching engine là code Ruby thuần, tốn CPU, nên nhiều thread không nhanh hơn. Nhiều process thì mỗi process một CPU core. Process riêng còn cách ly lỗi: worker SOL_USDT chết không ảnh hưởng worker BTC_USDT.

```sh
bin/rails matching:run_all
```
```
started 3 workers: BTC_USDT, ETH_USDT, SOL_USDT
[matching BTC_USDT] started, 0 open orders restored
[matching ETH_USDT] started, 0 open orders restored
[matching SOL_USDT] started, 0 open orders restored
```
Cho bot chạy trên cả 3 market rồi giết worker SOL_USDT bằng <mark>kill -9</mark>:
```
worker SOL_USDT exited (signal 9), restarting
[matching SOL_USDT] started, 68 open orders restored
```
Một giây sau worker mới đã dựng lại sổ lệnh từ DB, 2 market còn lại không hề bị gián đoạn.

Đoạn kiểm tra tiền lock trong task đối soát ở trên viết theo từng market, chỉ đúng khi có một market: giờ USDT bị lock bởi lệnh mua của **cả** BTC_USDT lẫn ETH_USDT. Phải gom theo tài sản:

```ruby
# lib/tasks/exchange.rake

# Một tài sản có thể bị lock bởi nhiều market: USDT bị lock bởi lệnh mua của mọi market */USDT
Asset.find_each do |asset|
  active = Order.where(status: %w[pending open]).joins(:market)
  expected = active.where(side: "buy", markets: { quote_asset_id: asset.id }).sum(:locked_amount) +
             active.where(side: "sell", markets: { base_asset_id: asset.id }).sum(:locked_amount)
  report.("#{asset.code}: tiền lock = lock của lệnh đang chờ", Account.where(asset:).sum(:locked) == expected)
end
```
Bài 11 sẽ viết lại task này một lần nữa, khi có thêm ví margin và futures.

Về hiệu năng, mỗi market có worker riêng nên tổng thông lượng tăng theo số market, cho tới khi PostgreSQL trở thành nút cổ chai (mọi worker cùng ghi vào một database). Lúc đó sàn thật chia database theo nhóm market, hoặc như đã nói ở phần trên, giữ trạng thái trong RAM và chỉ ghi log tuần tự.

#### Còn thiếu gì để thành sàn thật

| Nhóm | Còn thiếu |
|---|---|
| Pháp lý | Giấy phép hoạt động, KYC (xác minh danh tính), AML (chống rửa tiền), báo cáo cho cơ quan quản lý |
| Tài khoản | Đăng nhập với 2FA, API key có chữ ký HMAC thay vì một token cố định, phân quyền key (chỉ đọc, được giao dịch, được rút) |
| Ví | Kết nối blockchain thật, chờ đủ số xác nhận mới cộng tiền, hot wallet / cold wallet, duyệt lệnh rút, giới hạn rút theo ngày |
| Giao dịch | FOK, post-only, OCO, sửa lệnh, nhiều chế độ self-trade prevention |
| Vận hành | Process manager tự khởi động lại worker (systemd, Kubernetes), giám sát độ trễ hàng đợi, cảnh báo khi đối soát lệch, backup và chạy dự phòng |
| An toàn thị trường | Phát hiện wash trading, spoofing, thao túng giá; ngắt giao dịch khi giá biến động quá mạnh |
| Kiểm toán | Audit code và bảo mật định kỳ, chứng minh dự trữ (proof of reserves) |

Phần lớn những thứ trên không phải vấn đề code mà là vấn đề vận hành và pháp lý. Đó cũng là lý do series này chỉ nên dùng để học.

#### Tổng kết phần spot

| Bài | Nội dung chính |
|---|---|
| 1 | Khái niệm (order book, maker/taker, price-time priority), kiến trúc, dựng project với OrbStack |
| 2 | Số dư available/locked, sổ cái, cộng trừ trong câu UPDATE, check constraint, tránh deadlock |
| 3 | Market (tick size, lot size, min notional), vòng đời lệnh, lock tiền, hàng đợi trong PostgreSQL |
| 4 | Matching engine bằng Ruby thuần: price level, sổ lệnh, price-time priority, IOC, market buy, self-trade prevention |
| 5 | Settlement chuyển tiền và thu phí, matching worker với advisory lock, LISTEN/NOTIFY, crash-only |
| 6 | API dữ liệu thị trường: depth, trades, ticker 24h, nến OHLCV với date_bin |
| 7 | Realtime với Action Cable và Redis, client Node, bot tạo dữ liệu |
| 8 | Test bất biến, đối soát, rate limit, đo hiệu năng, chạy nhiều market song song |

Cấu trúc thư mục cuối cùng:
```
app
  |––channels
       |––application_cable/connection.rb
       |––market_channel.rb
       |––user_channel.rb
  |––controllers
       |––balances, deposits, withdrawals, users, orders, markets
  |––lib/matching
       |––book_order.rb, price_level.rb, order_book.rb, engine.rb
  |––models
       |––user, asset, account, ledger_entry, ledger, market, order, trade, engine_command
  |––services
       |––place_order.rb, cancel_order.rb, settlement.rb, matching_worker.rb, broadcaster.rb
lib/tasks
  |––matching.rake, exchange.rake
script
  |––bot.rb, bench_engine.rb, bench_settlement.rb
client
  |––watch.mjs
spec
  |––matching/engine_spec.rb
  |––services/settlement_spec.rb, invariants_spec.rb
compose.yml
```
```sh
bundle exec rspec
```
```
18 examples, 0 failures
```

Phần spot đến đây là đủ. Series còn tiếp với những tính năng làm nên phần lớn khối lượng giao dịch của các sàn crypto: **lệnh stop** (stop-loss, take-profit), **margin** và **futures vĩnh cửu**, rồi kết thúc bằng câu hỏi: **sàn kiếm tiền bằng cách nào**. Một bài tập cho phần spot nếu các bro muốn làm thêm: gửi sổ lệnh dạng delta kèm số thứ tự như đã nói ở bài 7.
