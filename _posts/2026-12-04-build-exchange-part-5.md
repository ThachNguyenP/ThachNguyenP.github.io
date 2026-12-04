---
layout: post
title:  "274. Xây dựng sàn giao dịch (Worker & thanh toán)."
date:   2026-12-04 15:04:00 +0700
author: thach
categories: [Coding]
tags: [Ruby, Rails]
image: assets/images/post_274/exchange-settlement.png
series: build-exchange
---
Đã có hàng đợi lệnh (bài 3) và engine khớp lệnh trong RAM (bài 4). Bài này nối 2 phần lại:
- **Settlement**: nhận kết quả từ engine, tạo trade, chuyển tiền giữa người mua, người bán và sàn.
- **Matching worker**: process chạy nền, đọc hàng đợi theo thứ tự và gọi settlement.

#### Settlement

Với mỗi lần khớp (<mark>Fill</mark>) giá <mark>p</mark>, khối lượng <mark>q</mark>, tiền chạy như sau:

| Ai | Mất | Nhận |
|---|---|---|
| Người mua | p × q USDT (từ locked) | q BTC trừ phí |
| Người bán | q BTC (từ locked) | p × q USDT trừ phí |
| Sàn | | phí BTC của người mua + phí USDT của người bán |

Mỗi bên trả phí bằng **tài sản mình nhận được**, theo mức maker hoặc taker tùy vai trò trong lần khớp đó.

```ruby
# app/services/settlement.rb

# Chạy bên trong matching worker: đưa command vào engine rồi ghi kết quả xuống DB.
# Mỗi command được xử lý trong đúng một transaction.
class Settlement
  def initialize(market, engine)
    @market = market
    @engine = engine
    @base = market.base_asset
    @quote = market.quote_asset
    @fees = User.fee_collector
    @sequence = market.orders.maximum(:sequence) || 0
    @accounts = {}
  end

  # Trả về danh sách event để broadcast sau khi commit
  def process(command)
    @events = []
    Ledger.post do |ledger|
      @ledger = ledger
      order = command.order
      case command.kind
      when "place" then place(order)
      when "cancel" then cancel(order)
      end
      command.update!(processed_at: Time.current)
    end
    @events
  end

  private

  def place(order)
    return unless order.status == "pending"

    order.sequence = (@sequence += 1)
    result = @engine.place(incoming(order))

    makers = Order.where(id: result.fills.map(&:maker_id)).index_by(&:id)
    result.fills.each { |fill| settle(fill, makers.fetch(fill.maker_id), order) }

    order.status = result.status
    if order.open?
      release_excess(order)
    else
      release_lock(order)
    end
    order.save!
    @events << [:order, order]
  end

  def cancel(order)
    return unless order.status == "open" && @engine.cancel(order.id)

    order.status = "cancelled"
    release_lock(order)
    order.save!
    @events << [:order, order]
  end

  def settle(fill, maker, taker)
    buyer, seller = taker.buy? ? [taker, maker] : [maker, taker]
    quantity = fill.quantity
    quote_quantity = fill.price * quantity

    buyer_fee = @base.floor(quantity * fee_rate(buyer, taker))
    seller_fee = @quote.floor(quote_quantity * fee_rate(seller, taker))

    trade = Trade.create!(market: @market, maker_order: maker, taker_order: taker, taker_side: taker.side,
                          price: fill.price, quantity:, quote_quantity:, buyer_fee:, seller_fee:)

    # Người mua: trả USDT đang lock, nhận BTC (trừ phí)
    @ledger.add(account(buyer.user_id, @quote), :locked, -quote_quantity, :trade, trade)
    @ledger.add(account(buyer.user_id, @base), :available, quantity - buyer_fee, :trade, trade)
    # Người bán: trả BTC đang lock, nhận USDT (trừ phí)
    @ledger.add(account(seller.user_id, @base), :locked, -quantity, :trade, trade)
    @ledger.add(account(seller.user_id, @quote), :available, quote_quantity - seller_fee, :trade, trade)
    # Sàn thu phí
    @ledger.add(account(@fees.id, @base), :available, buyer_fee, :fee, trade)
    @ledger.add(account(@fees.id, @quote), :available, seller_fee, :fee, trade)

    buyer.locked_amount -= quote_quantity
    seller.locked_amount -= quantity
    [buyer, seller].each do |o|
      o.filled_quantity += quantity
      o.filled_quote += quote_quantity
    end

    if fill.maker_done
      maker.status = "filled"
      release_lock(maker)
    end
    maker.save!
    @events << [:trade, trade] << [:order, maker]
  end

  def fee_rate(order, taker) = order.equal?(taker) ? @market.taker_fee_rate : @market.maker_fee_rate

  # Trả lại toàn bộ phần còn lock khi lệnh kết thúc
  def release_lock(order)
    return unless order.locked_amount.positive?

    @ledger.unlock(account(order.user_id, order.locked_asset), order.locked_amount, order)
    order.locked_amount = 0
  end

  # Lệnh mua limit khớp được giá rẻ hơn giá đặt: phần tiền lock dư được trả lại ngay
  def release_excess(order)
    return unless order.buy?

    excess = order.locked_amount - order.price * order.remaining_quantity
    return unless excess.positive?

    @ledger.unlock(account(order.user_id, @quote), excess, order)
    order.locked_amount -= excess
  end

  def account(user_id, asset)
    @accounts[[user_id, asset.id]] ||= Account.find_or_create_by!(user_id:, asset:)
  end

  def incoming(order)
    Matching::Incoming.new(id: order.id, user_id: order.user_id, side: order.side, ord_type: order.ord_type,
                           time_in_force: order.time_in_force, price: order.price,
                           quantity: order.quantity, quote_amount: order.quote_amount)
  end
end
```

Vài điểm cần giải thích:
- **Một command, một transaction.** Engine khớp, tạo trade, cộng trừ số dư, cập nhật lệnh, đánh dấu command đã xử lý: tất cả commit cùng lúc hoặc không gì cả. Nếu worker chết giữa chừng, command vẫn chưa được đánh dấu và sẽ được xử lý lại từ đầu.
- **sequence** được gán ở đây chứ không phải lúc API nhận lệnh. Thứ tự "đến trước" là thứ tự engine nhận được, đó mới là thứ tự thật.
- **Tiền lock dư.** Đặt mua 0.5 BTC giá 60200 thì lock 30100 USDT. Nếu một phần khớp ở 60100 (rẻ hơn), số tiền lock sẽ dư ra so với phần còn lại. <mark>release_excess</mark> trả phần dư về ngay, để lệnh đang mở luôn lock đúng <mark>giá × khối lượng còn lại</mark>.
- **Phí làm tròn xuống** theo số chữ số của tài sản. Làm tròn kiểu gì cũng được, miễn là tiền không tự sinh ra: người mua nhận <mark>q - phí</mark>, sàn nhận đúng <mark>phí</mark>, tổng vẫn là <mark>q</mark>.
- **Events.** Settlement trả về danh sách trade và lệnh vừa thay đổi. Bài 7 sẽ dùng nó để đẩy realtime. Chỉ đẩy **sau khi commit**, để client không bao giờ thấy thứ chưa thật sự xảy ra.

#### Matching worker

```ruby
# app/services/matching_worker.rb

# Mỗi market có đúng một worker chạy: đọc command theo thứ tự, khớp lệnh, ghi DB.
#
#   bin/rails matching:run MARKET=BTC_USDT
class MatchingWorker
  BATCH = 100

  def initialize(market)
    @market = market
    @stopping = false
  end

  def run
    # Kết nối riêng cho advisory lock và LISTEN, giữ suốt vòng đời worker
    @listener = ActiveRecord::Base.connection_pool.checkout.raw_connection
    acquire_lock!
    @listener.exec("LISTEN engine_commands")

    rebuild
    trap_signals
    log "started, #{@engine.book.size} open orders restored"

    until @stopping
      process_pending
      @listener.wait_for_notify(1) # ngủ tới khi có NOTIFY hoặc hết 1 giây
    end
    log "stopped"
  end

  private

  # Chỉ một worker cho mỗi market: worker thứ hai sẽ không lấy được lock và dừng lại
  def acquire_lock!
    locked = @listener.exec_params("SELECT pg_try_advisory_lock($1)", [@market.id]).getvalue(0, 0)
    abort "another worker is running for #{@market.symbol}" unless locked == true || locked == "t"
  end

  # Dựng lại sổ lệnh từ các lệnh đang open trong DB, theo đúng thứ tự đến
  def rebuild
    @engine = Matching::Engine.new(lot_size: @market.lot_size)
    @market.orders.where(status: "open").order(:sequence).each do |o|
      @engine.restore(Matching::BookOrder.new(id: o.id, user_id: o.user_id, side: o.side, price: o.price,
                                              remaining: o.remaining_quantity))
    end
    @settlement = Settlement.new(@market, @engine)
  end

  def process_pending
    loop do
      commands = EngineCommand.pending.where(market: @market).includes(:order).limit(BATCH).to_a
      break if commands.empty?

      commands.each do |command|
        events = @settlement.process(command)
        Broadcaster.events(@market, events)
      rescue => e
        # Sổ lệnh trong RAM có thể đã lệch với DB (transaction đã rollback).
        # Cách an toàn nhất: dừng hẳn, để process manager khởi động lại và dựng lại sổ lệnh.
        log "#{e.class}: #{e.message} while processing command #{command.id}"
        raise
      end
      Broadcaster.depth(@market, @engine.book)
    end
  end

  def trap_signals
    %w[INT TERM].each { |sig| Signal.trap(sig) { @stopping = true } }
  end

  def log(message) = Rails.logger.info("[matching #{@market.symbol}] #{message}").tap { puts "[matching #{@market.symbol}] #{message}" }
end
```

**Advisory lock.** Nếu lỡ chạy 2 worker cho cùng một market, hai sổ lệnh trong RAM sẽ khác nhau và mọi thứ hỏng. <mark>pg_try_advisory_lock(market_id)</mark> là khóa do ứng dụng tự đặt tên trong PostgreSQL. Worker đầu tiên lấy được, worker thứ hai nhận <mark>false</mark> và tự thoát. Khóa này gắn với kết nối, nên khi worker chết thì PostgreSQL tự nhả khóa.

**LISTEN / NOTIFY.** Thay vì cứ 50ms lại query xem có lệnh mới không, worker gọi <mark>wait_for_notify(1)</mark>: ngủ cho tới khi có <mark>NOTIFY</mark> từ API, hoặc tối đa 1 giây. Có lệnh là xử lý gần như ngay lập tức, không có lệnh thì gần như không tốn gì.

**Crash-only.** Engine sửa sổ lệnh trong RAM **trước** khi transaction commit. Nếu transaction lỗi và rollback, RAM và DB không còn khớp nhau. Thay vì cố sửa lại cho đúng, worker dừng hẳn. Khi được khởi động lại, <mark>rebuild</mark> dựng sổ lệnh từ các lệnh <mark>open</mark> trong DB theo thứ tự <mark>sequence</mark>, và command bị lỗi vẫn còn trong hàng đợi để xử lý lại. DB luôn là nguồn sự thật, RAM chỉ là bản sao để chạy nhanh.

<mark>Broadcaster</mark> sẽ viết ở bài 7. Tạm thời có thể tạo một class rỗng:
```ruby
# app/services/broadcaster.rb

class Broadcaster
  def self.events(market, events) = nil
  def self.depth(market, book) = nil
end
```

Rake task để chạy worker:
```ruby
# lib/tasks/matching.rake

namespace :matching do
  desc "Run the matching engine for one market, e.g. MARKET=BTC_USDT"
  task run: :environment do
    $stdout.sync = true
    MatchingWorker.new(Market.find_by!(symbol: ENV.fetch("MARKET"))).run
  end
end
```

#### Chạy thử

Mở 2 terminal:
```sh
# terminal 1
bin/rails s

# terminal 2
MARKET=BTC_USDT bin/rails matching:run
```
```
[matching BTC_USDT] started, 0 open orders restored
```

Terminal thứ 3: tạo 2 người dùng. Alice có 100000 USDT, Bob có 2 BTC.
```sh
./api.sh POST /users '{"email":"alice@example.com"}'   # lưu token vào biến A
./api.sh POST /users '{"email":"bob@example.com"}'     # lưu token vào biến B
TOKEN=$A ./api.sh POST /deposits '{"asset":"USDT","amount":"100000"}'
TOKEN=$B ./api.sh POST /deposits '{"asset":"BTC","amount":"2"}'
```

Bob đặt 2 lệnh bán:
```sh
TOKEN=$B ./api.sh POST /orders '{"market":"BTC_USDT","side":"sell","type":"limit","price":"60000","quantity":"0.5"}'
TOKEN=$B ./api.sh POST /orders '{"market":"BTC_USDT","side":"sell","type":"limit","price":"60100","quantity":"0.5"}'
```

Alice mua 0.7 BTC, chấp nhận giá tối đa 60100:
```sh
TOKEN=$A ./api.sh POST /orders '{"market":"BTC_USDT","side":"buy","type":"limit","price":"60100","quantity":"0.7"}'
TOKEN=$A ./api.sh GET /orders
```
```json
[{"id":3,"market":"BTC_USDT","side":"buy","type":"limit","time_in_force":"gtc","status":"filled","price":"60100.0","quantity":"0.7","quote_amount":null,"filled_quantity":"0.7","filled_quote":"42020.0","average_price":"60028.571429","created_at":"..."}]
```
Lệnh khớp 0.5 BTC ở 60000 rồi 0.2 BTC ở 60100, tổng 42020 USDT, giá trung bình 60028.57. Kiểm tra số dư:
```sh
TOKEN=$A ./api.sh GET /balances
TOKEN=$B ./api.sh GET /balances
```
```json
[{"asset":"BTC","available":"0.6986","locked":"0.0"},{"asset":"USDT","available":"57980.0","locked":"0.0"}]
[{"asset":"BTC","available":"1.0","locked":"0.3"},{"asset":"USDT","available":"41977.98","locked":"0.0"}]
```
Tính tay để đối chiếu:
- **Alice** (taker, phí 0.2%): trả 42020 USDT, còn 100000 - 42020 = 57980. Nhận 0.7 BTC trừ phí 0.0014 BTC = 0.6986.
- **Bob** (maker, phí 0.1%): nhận 42020 USDT trừ phí 42.02 = 41977.98. Đã bán 0.7 BTC, 1 BTC còn available, 0.3 BTC vẫn lock cho phần còn lại của lệnh bán giá 60100.
- **Sàn** thu 0.0014 BTC và 42.02 USDT.

#### Thử giết worker

Đây là bài test thú vị nhất. Cho một con bot đặt lệnh liên tục (bài 7 có code), rồi giết worker bằng <mark>kill -9</mark>, không cho nó kịp dọn dẹp gì:
```sh
kill -9 <pid của worker>
```
Trong lúc worker chết, API vẫn nhận lệnh bình thường. Lệnh nằm ở trạng thái <mark>pending</mark>, command xếp hàng trong DB. Chạy lại worker:
```
[matching BTC_USDT] started, 16 open orders restored
```
Worker dựng lại 16 lệnh đang mở từ DB, rồi xử lý hết các command còn tồn. Kiểm tra lại thì không còn command nào chưa xử lý, và số dư của mọi người khớp hoàn toàn với sổ cái (bài 8 sẽ viết task đối soát này).

#### Test cho settlement

Viết vài helper để test không phải dựng worker thật, chỉ chạy settlement đồng bộ:
```ruby
# spec/support/exchange_helpers.rb

module ExchangeHelpers
  def d(value) = BigDecimal(value.to_s)

  def btc = Asset.find_or_create_by!(code: "BTC") { it.precision = 8 }
  def usdt = Asset.find_or_create_by!(code: "USDT") { it.precision = 6 }

  def market
    @market ||= Market.create!(symbol: "BTC_USDT", base_asset: btc, quote_asset: usdt,
                               tick_size: "0.01", lot_size: "0.0001", min_notional: "5")
  end

  def user_with(btc: 0, usdt: 0)
    user = User.create!(email: "user#{SecureRandom.hex(4)}@example.com")
    Ledger.post do |l|
      l.add(user.account_for(self.btc), :available, btc, :deposit) if btc.positive?
      l.add(user.account_for(self.usdt), :available, usdt, :deposit) if usdt.positive?
    end
    user
  end

  def place(user, side:, type: "limit", **params)
    order = PlaceOrder.call(user:, market:, params: { side:, ord_type: type, **params.transform_values { it.is_a?(Numeric) ? d(it) : it } })
    raise "invalid order: #{order.errors.full_messages}" unless order.persisted?
    order
  end

  # Chạy engine giống worker nhưng đồng bộ, để test
  def engine = @engine ||= Matching::Engine.new(lot_size: market.lot_size)
  def settlement = @settlement ||= Settlement.new(market, engine)

  def run_engine
    EngineCommand.pending.where(market:).each { settlement.process(it) }
  end

  def balance(user, asset)
    account = user.account_for(asset).reload
    [account.available, account.locked]
  end
end

RSpec.configure { it.include ExchangeHelpers }
```
Nhớ bỏ comment dòng <mark>Rails.root.glob('spec/support/**/*.rb')...</mark> trong <mark>spec/rails_helper.rb</mark> để RSpec nạp thư mục support.

```ruby
# spec/services/settlement_spec.rb

require "rails_helper"

RSpec.describe Settlement do
  let(:alice) { user_with(usdt: 100_000) }
  let(:bob) { user_with(btc: 2) }

  it "settles a trade with maker and taker fees" do
    place(bob, side: "sell", price: 60_000, quantity: 1)
    run_engine
    place(alice, side: "buy", price: 60_000, quantity: 1)
    run_engine

    trade = Trade.last
    expect([trade.price, trade.quantity, trade.taker_side]).to eq [d(60_000), d(1), "buy"]

    # Alice là taker (0.2%): nhận 1 BTC trừ 0.002 BTC phí
    expect(balance(alice, btc)).to eq [d("0.998"), 0]
    expect(balance(alice, usdt)).to eq [d(40_000), 0]
    # Bob là maker (0.1%): nhận 60000 USDT trừ 60 USDT phí
    expect(balance(bob, usdt)).to eq [d(59_940), 0]
    expect(balance(bob, btc)).to eq [d(1), 0]
    # Sàn thu phí
    expect(balance(User.fee_collector, btc)).to eq [d("0.002"), 0]
    expect(balance(User.fee_collector, usdt)).to eq [d(60), 0]
  end

  it "keeps exactly price * remaining locked for a partially filled buy" do
    place(bob, side: "sell", price: 59_000, quantity: 0.5)
    run_engine
    order = place(alice, side: "buy", price: 60_000, quantity: 1)
    run_engine

    expect(order.reload.status).to eq "open"
    expect(order.locked_amount).to eq d(30_000)
    expect(balance(alice, usdt)).to eq [d(40_500), d(30_000)]
  end

  it "unlocks the remainder when an order is cancelled" do
    order = place(alice, side: "buy", price: 60_000, quantity: 1)
    run_engine
    CancelOrder.call(order)
    run_engine

    expect(order.reload.status).to eq "cancelled"
    expect(balance(alice, usdt)).to eq [d(100_000), 0]
  end

  it "spends a market buy budget and returns the rest" do
    place(bob, side: "sell", price: 60_000, quantity: 0.1)
    run_engine
    order = place(alice, side: "buy", type: "market", quote_amount: 10_000)
    run_engine

    expect(order.reload).to have_attributes(status: "cancelled", filled_quantity: d(0.1))
    expect(balance(alice, usdt)).to eq [d(94_000), 0]
  end

  it "can rebuild the order book after a restart" do
    place(bob, side: "sell", price: 61_000, quantity: 0.3)
    place(bob, side: "sell", price: 60_000, quantity: 0.2)
    run_engine

    worker = MatchingWorker.new(market)
    worker.send(:rebuild)

    expect(worker.instance_variable_get(:@engine).book.depth("sell")).to eq engine.book.depth("sell")
  end
end
```
Case "keeps exactly price * remaining locked" kiểm tra đúng tình huống tiền lock dư: Alice lock 60000 USDT, khớp 0.5 BTC ở 59000 (tốn 29500), phần còn lại 0.5 BTC chỉ cần lock 30000. Số dư 500 phải được trả về available ngay: 40000 + 500 = 40500.

Case market buy: Alice muốn chi 10000 USDT nhưng trên sổ chỉ có 0.1 BTC (6000 USDT). Lệnh khớp 0.1 BTC, hết thanh khoản nên bị hủy, 4000 USDT còn lại được trả về.

Sàn đã chạy được từ đầu tới cuối. Bài tiếp theo sẽ làm các API dữ liệu thị trường: sổ lệnh, lịch sử khớp, thống kê 24h và nến.
