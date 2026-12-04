---
layout: post
title:  "278. Xây dựng sàn giao dịch (Lệnh stop: stop-loss, take-profit)."
date:   2026-12-04 15:08:00 +0700
author: thach
categories: [Coding]
tags: [Ruby, Rails]
image: assets/images/post_278/exchange-stop-orders.png
series: build-exchange
---
8 bài trước đã làm xong phần spot: đặt lệnh, khớp lệnh, thanh toán, dữ liệu thị trường, realtime. Từ bài này series đi tiếp sang những tính năng mà người chơi crypto dùng hằng ngày nhưng ít ai biết bên trong chạy thế nào: **lệnh stop**, **margin** và **futures**. Bài cuối sẽ trả lời câu hỏi mà nhiều bro thắc mắc: **sàn kiếm tiền bằng cách nào**.

#### Lệnh stop là gì

Giả sử các bro mua 0.5 BTC ở giá 60 000 USDT. Các bro muốn:
- Nếu giá giảm xuống 57 000 thì **tự động bán** để cắt lỗ, không phải ngồi canh màn hình. Đây là <mark>stop-loss</mark>.
- Nếu giá tăng lên 66 000 thì **tự động bán** để chốt lời. Đây là <mark>take-profit</mark>.

Cả hai đều là **lệnh stop**: một lệnh có thêm <mark>stop_price</mark> (giá kích hoạt). Lệnh chưa làm gì cho tới khi giá thị trường chạm stop_price, lúc đó sàn mới gửi nó vào matching engine như một lệnh bình thường.

| Loại | Khi chạm giá kích hoạt | Ưu điểm | Nhược điểm |
|---|---|---|---|
| <mark>Stop market</mark> | Gửi lệnh market | Gần như chắc chắn được khớp | Có thể khớp ở giá tệ hơn stop_price (trượt giá) |
| <mark>Stop limit</mark> | Gửi lệnh limit với giá do người dùng đặt | Không bao giờ khớp tệ hơn giá limit | Giá chạy quá nhanh thì lệnh nằm trên sổ mà không khớp |

Điểm quan trọng nhất: **lệnh stop không nằm trên sổ lệnh**. Không ai nhìn thấy nó, nó không chiếm chỗ trong hàng đợi giá, và cũng không khớp với lệnh khác cho tới khi được kích hoạt.

#### Giá nào dùng để kích hoạt

Sàn spot thường dùng **giá khớp gần nhất** (last price). Series này cũng vậy: mỗi lần có trade mới, worker kiểm tra xem có lệnh stop nào chạm giá không.

Sàn futures thường cho chọn thêm <mark>mark price</mark> (bài 11 sẽ nói kỹ), để một cú "râu nến" do ai đó cố ý đập giá không kích hoạt hàng loạt stop-loss.

#### Hướng kích hoạt

Stop-loss của lệnh bán kích hoạt khi giá **giảm** xuống stop_price, còn take-profit của lệnh bán kích hoạt khi giá **tăng** lên stop_price. Thay vì có 2 loại lệnh, chúng ta xác định **hướng** ngay lúc đặt lệnh, dựa vào giá hiện tại:
- stop_price ≥ giá hiện tại: chờ giá đi **lên** (<mark>up</mark>)
- stop_price < giá hiện tại: chờ giá đi **xuống** (<mark>down</mark>)

Nhờ vậy một cơ chế dùng được cho cả 4 trường hợp: stop-loss / take-profit, cho lệnh mua lẫn lệnh bán. Ví dụ đang short (bán trước, mua lại sau) thì stop-loss là lệnh **mua** khi giá tăng.

#### Migration

Bài này và 2 bài sau dùng chung một migration. Các cột cho margin và futures sẽ được giải thích ở bài tương ứng.

```ruby
# db/migrate/20261204000003_add_derivatives.rb

class AddDerivatives < ActiveRecord::Migration[8.1]
  def change
    # Ví: spot, margin, futures. Mỗi user có một account cho mỗi (tài sản, ví)
    add_column :accounts, :wallet, :string, null: false, default: "spot"
    add_column :accounts, :allow_negative, :boolean, null: false, default: false
    add_column :accounts, :borrowed, :decimal, precision: 36, scale: 18, null: false, default: 0
    add_column :accounts, :interest, :decimal, precision: 36, scale: 18, null: false, default: 0
    remove_index :accounts, [:user_id, :asset_id]
    add_index :accounts, [:user_id, :asset_id, :wallet], unique: true
    remove_check_constraint :accounts, name: "available_not_negative"
    add_check_constraint :accounts, "allow_negative OR available >= 0", name: "available_not_negative"
    add_check_constraint :accounts, "borrowed >= 0 AND interest >= 0", name: "debt_not_negative"

    add_column :users, :margin_liquidating, :boolean, null: false, default: false

    # Market: spot hoặc perpetual (hợp đồng tương lai vĩnh cửu)
    add_column :markets, :kind, :string, null: false, default: "spot"
    add_reference :markets, :index_market, foreign_key: { to_table: :markets }
    add_column :markets, :funding_rate, :decimal, precision: 10, scale: 8
    add_column :markets, :funded_at, :datetime

    add_column :orders, :wallet, :string, null: false, default: "spot"
    add_column :orders, :stop_price, :decimal, precision: 36, scale: 18
    add_column :orders, :stop_direction, :string # up | down
    add_column :orders, :triggered_at, :datetime
    add_column :orders, :reduce_only, :boolean, null: false, default: false
    add_column :orders, :leverage, :integer
    add_column :orders, :lock_unit, :decimal, precision: 36, scale: 18 # futures: tiền giữ cho mỗi đơn vị khối lượng
    add_column :orders, :liquidation, :boolean, null: false, default: false

    create_table :positions do |t|
      t.references :user, null: false, foreign_key: true
      t.references :market, null: false, foreign_key: true
      t.decimal :size, precision: 36, scale: 18, null: false, default: 0 # dương: long, âm: short
      t.decimal :entry_price, precision: 36, scale: 18, null: false, default: 0
      t.integer :leverage, null: false, default: 10
      t.decimal :realized_pnl, precision: 36, scale: 18, null: false, default: 0
      t.timestamps
      t.index [:user_id, :market_id], unique: true
    end
  end
end
```
```sh
bin/rails db:migrate
```

Với lệnh stop, chỉ cần 3 cột: <mark>stop_price</mark>, <mark>stop_direction</mark> và <mark>triggered_at</mark> (thời điểm kích hoạt, để người dùng biết lệnh được gửi đi lúc nào).

#### Vòng đời lệnh stop

Lệnh thường đi qua <mark>pending → open → filled / cancelled</mark>. Lệnh stop có thêm trạng thái <mark>untriggered</mark>:

```
pending ──> untriggered ──(giá chạm stop)──> open / filled / cancelled
   │              │
   │              └──(người dùng hủy)──> cancelled
   └──(giá đã vượt stop lúc worker nhận lệnh)──> kích hoạt ngay
```

```ruby
# app/models/order.rb

class Order < ApplicationRecord
  # ...
  def stop? = stop_price.present?
  def active? = status.in?(%w[pending untriggered open])
  def untriggered? = status == "untriggered"

  # Lệnh stop kích hoạt khi giá khớp gần nhất đi tới stop_price
  def stop_reached?(last_price)
    return false unless last_price

    stop_direction == "up" ? last_price >= stop_price : last_price <= stop_price
  end

  private

  def validate_wallet
    # ...
    errors.add(:stop_price, "must be a positive multiple of #{market.tick_size.to_s('F')}") if stop? && !market.valid_price?(stop_price)
  end
end
```

Hàm <mark>active?</mark> có thêm <mark>untriggered</mark>, nên <mark>CancelOrder</mark> ở bài 5 hủy được lệnh stop mà không phải sửa gì.

#### Đặt lệnh: lock tiền ngay từ đầu

Câu hỏi đầu tiên: lệnh stop chưa chạy thì có cần lock tiền không? **Có.** Nếu không lock, tới lúc kích hoạt người dùng có thể đã tiêu hết số dư, lệnh stop-loss mà người ta tin tưởng sẽ thất bại đúng lúc cần nhất. Các sàn lớn đều lock tiền cho lệnh stop ngay khi đặt.

<mark>PlaceOrder</mark> chỉ thêm một bước: xác định hướng kích hoạt.

```ruby
# app/services/place_order.rb

class PlaceOrder
  # ...
  def call
    order = @user.orders.new(market: @market, status: "pending", wallet: "spot", **@params.compact)
    # ...
    error = (set_stop_direction(order) if order.stop?) || (prepare_futures(order) if @market.perpetual?)
    return reject(order, error) if error

    Ledger.post do |ledger|
      order.locked_amount = order.amount_to_lock unless @market.perpetual?
      order.save!
      ledger.lock(@user.account_for(order.locked_asset, order.wallet), order.locked_amount, order) if order.locked_amount.positive?
      EngineCommand.create!(market: @market, order:, kind: "place")
    end
    order
  end

  private

  # Hướng kích hoạt được xác định lúc đặt lệnh: stop cao hơn giá hiện tại thì chờ giá đi lên, và ngược lại.
  # Nhờ vậy cùng một cơ chế dùng được cho cả stop-loss lẫn take-profit.
  # Trả về thông báo lỗi, hoặc nil nếu hợp lệ.
  def set_stop_direction(order)
    last = @market.last_price
    return "market has no trades yet" unless last

    order.stop_direction = order.stop_price >= last ? "up" : "down"
    nil
  end
end
```
Phần <mark>wallet</mark> và <mark>prepare_futures</mark> thuộc về bài margin và futures, tạm bỏ qua.

#### StopBook: danh sách lệnh chờ kích hoạt

Sổ lệnh (order book) ở bài 4 sắp xếp theo giá và thời gian để khớp. Lệnh stop không khớp với ai, chỉ cần trả lời một câu: "với giá vừa khớp, những lệnh nào đã tới lúc kích hoạt?". Một Hash là đủ:

```ruby
# app/lib/matching/stop_book.rb

module Matching
  # Các lệnh stop đang chờ kích hoạt. Không nằm trên sổ lệnh, không ai nhìn thấy.
  # direction "up": kích hoạt khi giá >= stop_price, "down": khi giá <= stop_price.
  class StopBook
    Stop = Struct.new(:id, :direction, :stop_price, :sequence, keyword_init: true)

    def initialize
      @stops = {}
    end

    def add(id:, direction:, stop_price:, sequence:)
      @stops[id] = Stop.new(id:, direction:, stop_price:, sequence:)
    end

    def remove(id) = @stops.delete(id)
    def include?(id) = @stops.key?(id)
    def size = @stops.size

    # Lấy ra (và xóa) các lệnh đã chạm giá, theo thứ tự đặt lệnh
    def triggered(last_price)
      hit = @stops.values.select do |s|
        s.direction == "up" ? last_price >= s.stop_price : last_price <= s.stop_price
      end
      hit.sort_by(&:sequence).each { @stops.delete(it.id) }.map(&:id)
    end
  end
end
```

<mark>triggered</mark> duyệt toàn bộ danh sách, độ phức tạp O(n). Vài nghìn lệnh stop thì không thành vấn đề. Sàn thật có hàng trăm nghìn lệnh stop mỗi market sẽ chia thành 2 cây sắp xếp theo giá (một cho "up", một cho "down"), mỗi lần chỉ cần lấy từ đầu cây tới mức giá hiện tại.

Lệnh kích hoạt cùng lúc được xử lý theo <mark>sequence</mark>, tức thứ tự đặt lệnh. Ai đặt stop trước thì được gửi vào engine trước, giống price-time priority.

#### Settlement: cất lệnh, kích hoạt lệnh

Settlement ở bài 5 nhận thêm một <mark>StopBook</mark>, và nhớ giá khớp gần nhất trong <mark>@last_price</mark>.

```ruby
# app/services/settlement.rb

class Settlement
  attr_reader :stops

  def initialize(market, engine, stops: Matching::StopBook.new)
    @market = market
    @engine = engine
    @stops = stops
    # ...
    @sequence = market.orders.maximum(:sequence) || 0
    @last_price = market.last_price
  end

  private

  def place(order)
    return unless order.status == "pending"

    order.sequence = (@sequence += 1)

    # Lệnh stop chưa tới giá: cất vào StopBook, chưa đưa lên sổ lệnh
    if order.stop? && !order.stop_reached?(@last_price)
      order.status = "untriggered"
      @stops.add(id: order.id, direction: order.stop_direction, stop_price: order.stop_price, sequence: order.sequence)
      order.save!
      @events << [:order, order]
      return
    end

    order.triggered_at = Time.current if order.stop?
    execute(order)
    trigger_stops
  end

  # Giá vừa thay đổi: kích hoạt các lệnh stop đã chạm giá.
  # Lệnh vừa kích hoạt có thể khớp ra giá mới, kích hoạt tiếp lệnh khác, nên phải lặp.
  def trigger_stops
    while @last_price && (ids = @stops.triggered(@last_price)).any?
      Order.where(id: ids).order(:sequence).each do |order|
        order.triggered_at = Time.current
        execute(order)
      end
    end
  end

  def execute(order)
    # ... (đưa lệnh vào engine, thanh toán các fill như bài 5)
  end

  def cancel(order)
    removed =
      if order.untriggered? then @stops.remove(order.id)
      elsif order.open? then @engine.cancel(order.id)
      end
    cancel_now(order) if removed
  end

  def settle(fill, maker, taker)
    @last_price = fill.price
    # ...
  end
end
```

Có 3 điểm cần để ý:

**1. Lệnh có thể kích hoạt ngay khi tới worker.** API tính hướng theo giá lúc đặt lệnh, nhưng từ lúc đó tới lúc worker xử lý, giá có thể đã chạy qua stop_price. <mark>place</mark> kiểm tra lại <mark>stop_reached?</mark> với giá mới nhất của worker, nếu đã chạm thì thực thi luôn.

**2. Kích hoạt dây chuyền.** Một stop-loss bán khớp xuống giá thấp hơn, giá thấp hơn đó lại chạm stop-loss của người khác, và cứ thế. Vì vậy <mark>trigger_stops</mark> là vòng <mark>while</mark>, chạy tới khi không còn lệnh nào chạm giá. Đây chính là cơ chế của những cú sập giá chớp nhoáng (flash crash) trên thị trường: stop-loss kích hoạt stop-loss.

**3. Mọi thứ nằm trong một transaction.** Lệnh gốc, các lệnh stop bị kích hoạt theo, toàn bộ tiền chuyển qua lại đều nằm trong transaction của command đang xử lý. Worker chết giữa chừng thì tất cả rollback.

#### Khởi động lại worker

StopBook nằm trong RAM. Worker chết thì mất, nên lúc khởi động phải dựng lại từ DB, giống sổ lệnh:

```ruby
# app/services/matching_worker.rb

def rebuild
  @engine = Matching::Engine.new(lot_size: @market.lot_size)
  @market.orders.where(status: "open").order(:sequence).each do |o|
    @engine.restore(Matching::BookOrder.new(id: o.id, user_id: o.user_id, side: o.side, price: o.price,
                                            remaining: o.remaining_quantity))
  end
  stops = Matching::StopBook.new
  @market.orders.where(status: "untriggered").order(:sequence).each do |o|
    stops.add(id: o.id, direction: o.stop_direction, stop_price: o.stop_price, sequence: o.sequence)
  end
  @settlement = Settlement.new(@market, @engine, stops:)
end
```

#### API

Controller chỉ cần nhận thêm <mark>stop_price</mark>:

```ruby
# app/controllers/orders_controller.rb

def create
  market = Market.find_by!(symbol: params.require(:market))
  order = PlaceOrder.call(user: current_user, market:, params: {
    side: params[:side], ord_type: params[:type], time_in_force: params[:time_in_force] || "gtc",
    wallet: params[:wallet], reduce_only: ActiveModel::Type::Boolean.new.cast(params[:reduce_only]) || false,
    price: decimal_param(:price), stop_price: decimal_param(:stop_price),
    quantity: decimal_param(:quantity), quote_amount: decimal_param(:quote_amount)
  })
  # ...
end
```

Giá BTC đang là 60 000. Đặt stop-loss bán 0.5 BTC khi giá xuống 59 000:
```sh
./api.sh POST /orders '{"market":"BTC_USDT","side":"sell","type":"market","quantity":"0.5","stop_price":"59000"}'
```
```json
{"id":1815,"market":"BTC_USDT","side":"sell","type":"market","status":"pending","stop_price":"59000.0","quantity":"0.5",...}
```
Một lúc sau:
```sh
./api.sh GET /orders/1815
```
```json
{"id":1815,"status":"untriggered","stop_price":"59000.0","quantity":"0.5","filled_quantity":"0.0",...}
```
0.5 BTC đã bị lock nhưng sổ lệnh (<mark>/markets/BTC_USDT/depth</mark>) không hề có lệnh bán này.

Take-profit bằng stop limit: khi giá lên 64 000 thì treo lệnh bán ở 65 000.
```sh
./api.sh POST /orders '{"market":"BTC_USDT","side":"sell","type":"limit","price":"65000","quantity":"0.5","stop_price":"64000"}'
```

#### Test

```ruby
# spec/services/stop_orders_spec.rb

RSpec.describe "stop orders" do
  let(:holder) { user_with(btc: 1) }
  let(:bidder) { user_with(usdt: 1_000_000) }

  before { trade_at(60_000) }

  it "waits off the book, then sells when the price falls to the stop (stop-loss)" do
    stop = place(holder, side: "sell", type: "market", quantity: "0.5", stop_price: 59_000)
    run_engine

    expect(stop.reload.status).to eq "untriggered"
    expect(stop.stop_direction).to eq "down"
    expect(balance(holder, btc)).to eq [d("0.5"), d("0.5")] # BTC bị lock ngay lúc đặt
    expect(engine.book.size).to eq 0                         # nhưng không nằm trên sổ lệnh

    place(bidder, side: "buy", price: 58_900, quantity: "0.5")
    trade_at(59_500)
    expect(stop.reload.status).to eq "untriggered"

    trade_at(59_000) # giá chạm stop => lệnh market bán vào lệnh mua 58 900
    expect(stop.reload.status).to eq "filled"
    expect(stop.average_price).to eq d(58_900)
    expect(balance(holder, btc)).to eq [d("0.5"), 0]
  end

  it "cascades: one triggered stop can move the price and trigger the next" do
    seller2 = user_with(btc: 1)
    place(bidder, side: "buy", price: 58_000, quantity: "0.1")
    place(bidder, side: "buy", price: 57_000, quantity: "0.1")
    first = place(holder, side: "sell", type: "market", quantity: "0.1", stop_price: 59_000)
    second = place(seller2, side: "sell", type: "market", quantity: "0.1", stop_price: 58_500)
    run_engine

    trade_at(59_000) # first khớp ở 58 000 => giá xuống dưới 58 500 => second kích hoạt, khớp ở 57 000
    expect([first.reload.average_price, second.reload.average_price]).to eq [d(58_000), d(57_000)]
  end
end
```
<mark>trade_at(price)</mark> là helper tạo một trade giữa 2 user mới để đặt "giá hiện tại" của market.

Test đầu cho thấy rõ **trượt giá**: stop ở 59 000 nhưng khớp ở 58 900, vì lệnh mua tốt nhất lúc đó chỉ có 58 900. Test thứ hai là kích hoạt dây chuyền: lệnh thứ hai chỉ kích hoạt vì lệnh thứ nhất đã đẩy giá xuống.

#### Những điều cần biết khi dùng lệnh stop

Lúc chạy thử với bot, tôi gặp một trường hợp thú vị: dùng script "cá voi" bán liên tục để đạp giá, stop-loss kích hoạt đúng nhưng lại bị **hủy mà không khớp được gì**. Lý do: mỗi lệnh bán lớn của cá voi đã ăn hết toàn bộ bên mua, lúc stop-loss được gửi vào thì sổ lệnh không còn lệnh mua nào. Lệnh market không có ai để khớp thì bị hủy (sàn thật gọi là <mark>expired</mark>).

Đây không phải bug mà là bản chất của thị trường. Nó dẫn tới vài lưu ý cho người dùng:
- **Stop market không đảm bảo giá.** Thị trường càng mỏng, giá càng chạy nhanh, trượt giá càng lớn.
- **Stop limit không đảm bảo khớp.** Giá lao qua giá limit thì lệnh nằm trên sổ mà không ai mua, đúng lúc các bro cần thoát nhất.
- **Đặt stop ở mốc tròn là đặt cùng chỗ với mọi người.** Rất nhiều stop-loss tập trung ở 60 000, 59 000. Người có vốn lớn biết điều đó và có thể cố ý đẩy giá tới đó để kích hoạt dây chuyền rồi mua lại giá rẻ. Hiện tượng này gọi là <mark>stop hunting</mark>.

Sau đó tôi thêm vào bot một <mark>market maker</mark>: tài khoản luôn treo 5 mức giá mua và 5 mức giá bán quanh giá hiện tại, cập nhật mỗi 2 giây. Có thanh khoản, stop-loss khớp được ngay sau khi kích hoạt. Sàn thật cũng sống nhờ những market maker như vậy (bài 12 sẽ nói thêm).

Bài tiếp theo: **margin**, vay tiền của sàn để giao dịch.
