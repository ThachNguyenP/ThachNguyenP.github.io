---
layout: post
title:  "272. Xây dựng sàn giao dịch (Market & đặt lệnh)."
date:   2026-12-04 15:02:00 +0700
author: thach
categories: [Coding]
tags: [Ruby, Rails]
image: assets/images/post_272/exchange-orders.png
series: build-exchange
---
Đã có ví, giờ tới phần người dùng đặt lệnh. Bài này làm 3 việc: định nghĩa market, kiểm tra một lệnh có hợp lệ không, và **lock tiền** rồi xếp lệnh vào hàng đợi. Việc khớp lệnh để dành cho 2 bài sau.

#### Migration

```ruby
# db/migrate/20261204000002_create_trading.rb

class CreateTrading < ActiveRecord::Migration[8.1]
  def change
    create_table :markets do |t|
      t.string :symbol, null: false, index: { unique: true }
      t.references :base_asset, null: false, foreign_key: { to_table: :assets }
      t.references :quote_asset, null: false, foreign_key: { to_table: :assets }
      t.decimal :tick_size, precision: 36, scale: 18, null: false
      t.decimal :lot_size, precision: 36, scale: 18, null: false
      t.decimal :min_notional, precision: 36, scale: 18, null: false
      t.decimal :maker_fee_rate, precision: 10, scale: 6, null: false, default: 0.001
      t.decimal :taker_fee_rate, precision: 10, scale: 6, null: false, default: 0.002
      t.timestamps
    end

    create_table :orders do |t|
      t.references :user, null: false, foreign_key: true
      t.references :market, null: false, foreign_key: true
      t.string :side, null: false          # buy | sell
      t.string :ord_type, null: false      # limit | market
      t.string :time_in_force, null: false, default: "gtc" # gtc | ioc
      t.decimal :price, precision: 36, scale: 18
      t.decimal :quantity, precision: 36, scale: 18
      t.decimal :quote_amount, precision: 36, scale: 18 # market buy: số tiền muốn chi
      t.decimal :filled_quantity, precision: 36, scale: 18, null: false, default: 0
      t.decimal :filled_quote, precision: 36, scale: 18, null: false, default: 0
      t.decimal :locked_amount, precision: 36, scale: 18, null: false, default: 0
      t.string :status, null: false, default: "pending"
      t.bigint :sequence
      t.timestamps
      t.index [:market_id, :status, :sequence]
      t.index [:user_id, :status]
    end

    create_table :trades do |t|
      t.references :market, null: false, foreign_key: true
      t.references :maker_order, null: false, foreign_key: { to_table: :orders }
      t.references :taker_order, null: false, foreign_key: { to_table: :orders }
      t.string :taker_side, null: false
      t.decimal :price, precision: 36, scale: 18, null: false
      t.decimal :quantity, precision: 36, scale: 18, null: false
      t.decimal :quote_quantity, precision: 36, scale: 18, null: false
      t.decimal :buyer_fee, precision: 36, scale: 18, null: false
      t.decimal :seller_fee, precision: 36, scale: 18, null: false
      t.datetime :created_at, null: false
      t.index [:market_id, :created_at]
    end

    create_table :engine_commands do |t|
      t.references :market, null: false, foreign_key: true
      t.references :order, null: false, foreign_key: true
      t.string :kind, null: false # place | cancel
      t.datetime :processed_at
      t.datetime :created_at, null: false
      t.index [:market_id, :id], where: "processed_at IS NULL", name: "index_engine_commands_pending"
    end
  end
end
```
Tạo luôn bảng <mark>trades</mark> để khỏi phải quay lại migration.

#### Market

Mỗi market có 3 quy tắc để lệnh không bị lẻ vô nghĩa:
- **tick_size**: bước giá. Với 0.01, giá 60000.01 hợp lệ, 60000.005 thì không.
- **lot_size**: bước khối lượng. Với 0.0001, mua 0.0005 BTC được, 0.00005 thì không.
- **min_notional**: giá trị lệnh tối thiểu (giá × khối lượng), chặn hàng nghìn lệnh bé tí làm nặng sổ lệnh.

```ruby
# app/models/market.rb

class Market < ApplicationRecord
  belongs_to :base_asset, class_name: "Asset"
  belongs_to :quote_asset, class_name: "Asset"
  has_many :orders
  has_many :trades

  def to_param = symbol

  def valid_price?(price) = price.positive? && (price % tick_size).zero?
  def valid_quantity?(quantity) = quantity.positive? && (quantity % lot_size).zero?

  def as_api
    { symbol:, base: base_asset.code, quote: quote_asset.code, tick_size:, lot_size:, min_notional:,
      maker_fee_rate:, taker_fee_rate: }
  end
end
```
Phép chia lấy dư <mark>%</mark> với <mark>BigDecimal</mark> cho kết quả chính xác, nên kiểm tra bước giá rất đơn giản. Với float thì <mark>0.3 % 0.1</mark> ra <mark>0.09999999999999998</mark>, không dùng được.

Thêm market vào seed:
```ruby
# db/seeds.rb

Market.find_or_create_by!(symbol: "BTC_USDT") do |m|
  m.base_asset = btc
  m.quote_asset = usdt
  m.tick_size = "0.01"     # giá nhảy tối thiểu 0.01 USDT
  m.lot_size = "0.0001"    # khối lượng tối thiểu 0.0001 BTC
  m.min_notional = "5"     # giá trị lệnh tối thiểu 5 USDT
end

User.fee_collector
```

#### Order

Vòng đời của một lệnh:

```
pending ──(engine nhận)──> open ──> filled
   │                        │
   └────────────────────────┴──> cancelled
```
- **pending**: API đã nhận, tiền đã lock, đang chờ engine xử lý.
- **open**: đang nằm trên sổ lệnh (có thể đã khớp một phần).
- **filled**: khớp hết.
- **cancelled**: bị hủy, có thể đã khớp một phần trước đó.

Lệnh lock bao nhiêu tiền:

| Lệnh | Lock | Ví dụ |
|---|---|---|
| Mua limit | giá × khối lượng (quote) | Mua 0.5 BTC giá 60000 → lock 30000 USDT |
| Mua market | số tiền muốn chi (quote) | "Mua 1000 USDT tiền BTC" → lock 1000 USDT |
| Bán limit / market | khối lượng (base) | Bán 0.5 BTC → lock 0.5 BTC |

Lệnh mua market không có giá, nên sàn không biết trước cần bao nhiêu USDT. Vì vậy người dùng phải nói luôn số tiền muốn chi (<mark>quote_amount</mark>), giống cách Binance làm với <mark>quoteOrderQty</mark>.

```ruby
# app/models/order.rb

class Order < ApplicationRecord
  # pending -> open -> filled / cancelled
  SIDES = %w[buy sell].freeze
  TYPES = %w[limit market].freeze

  belongs_to :user
  belongs_to :market
  has_many :engine_commands

  validates :side, inclusion: { in: SIDES }
  validates :ord_type, inclusion: { in: TYPES }
  validates :time_in_force, inclusion: { in: %w[gtc ioc] }
  validate :validate_amounts

  def buy? = side == "buy"
  def sell? = side == "sell"
  def limit? = ord_type == "limit"
  def market? = ord_type == "market"
  def active? = status.in?(%w[pending open])
  def open? = status == "open"

  def remaining_quantity = quantity ? quantity - filled_quantity : nil
  def average_price = filled_quantity.zero? ? nil : (filled_quote / filled_quantity).round(market.quote_asset.precision)

  # Tài sản bị lock khi đặt lệnh: lệnh mua lock quote (USDT), lệnh bán lock base (BTC)
  def locked_asset = buy? ? market.quote_asset : market.base_asset

  def amount_to_lock
    if buy?
      limit? ? price * quantity : quote_amount
    else
      quantity
    end
  end

  def as_api
    {
      id:, market: market.symbol, side:, type: ord_type, time_in_force:, status:,
      price:, quantity:, quote_amount:, filled_quantity:, filled_quote:,
      average_price:, created_at:
    }
  end

  private

  def validate_amounts
    return unless market && side.in?(SIDES) && ord_type.in?(TYPES)

    if limit?
      errors.add(:price, "must be a positive multiple of #{market.tick_size.to_s('F')}") unless price && market.valid_price?(price)
      errors.add(:quantity, "must be a positive multiple of #{market.lot_size.to_s('F')}") unless quantity && market.valid_quantity?(quantity)
      errors.add(:base, "order value must be at least #{market.min_notional.to_s('F')}") if errors.none? && price * quantity < market.min_notional
    elsif buy?
      # market buy: khách nói "tôi muốn chi X USDT"
      errors.add(:quote_amount, "must be at least #{market.min_notional.to_s('F')}") unless quote_amount && quote_amount >= market.min_notional
    else
      errors.add(:quantity, "must be a positive multiple of #{market.lot_size.to_s('F')}") unless quantity && market.valid_quantity?(quantity)
    end
  end
end
```
- <mark>filled_quantity</mark>, <mark>filled_quote</mark>: đã khớp bao nhiêu BTC, tốn bao nhiêu USDT. Chia cho nhau ra giá khớp trung bình.
- <mark>locked_amount</mark>: lệnh này **đang giữ** bao nhiêu tiền. Mỗi lần khớp sẽ giảm dần, khi lệnh kết thúc thì phần còn lại được trả về available.
- <mark>sequence</mark>: thứ tự engine nhận lệnh, dùng cho quy tắc "ai đến trước khớp trước".

#### Hàng đợi cho engine

Như đã phân tích ở bài 1, API không tự khớp lệnh mà ghi một command vào bảng <mark>engine_commands</mark>:

```ruby
# app/models/engine_command.rb

# Hàng đợi lệnh cho matching engine, mỗi market một hàng.
class EngineCommand < ApplicationRecord
  belongs_to :market
  belongs_to :order

  scope :pending, -> { where(processed_at: nil).order(:id) }

  # Đánh thức worker đang LISTEN (gửi khi transaction commit)
  after_create_commit { self.class.with_connection { it.execute("NOTIFY engine_commands, '#{market_id.to_i}'") } }
end
```
<mark>NOTIFY</mark> là tính năng pub/sub có sẵn của PostgreSQL. Worker ở bài 5 sẽ <mark>LISTEN engine_commands</mark> để thức dậy ngay khi có lệnh mới. Gửi trong <mark>after_create_commit</mark> để worker chỉ được báo khi dữ liệu đã thật sự nằm trong DB.

Index <mark>index_engine_commands_pending</mark> là partial index: chỉ chứa command chưa xử lý, nên dù bảng có hàng triệu dòng cũ, câu query tìm việc của worker vẫn nhanh.

#### Đặt lệnh và hủy lệnh

```ruby
# app/services/place_order.rb

# Nhận lệnh từ API: kiểm tra, lock tiền, rồi xếp vào hàng đợi của engine.
# Việc khớp lệnh do worker làm, nên lệnh mới luôn ở trạng thái "pending".
class PlaceOrder
  def self.call(...) = new(...).call

  def initialize(user:, market:, params:)
    @user = user
    @market = market
    @params = params
  end

  def call
    order = @user.orders.new(market: @market, status: "pending", **@params)
    order.time_in_force = "ioc" if order.market? # lệnh market không bao giờ nằm trên sổ lệnh
    return order unless order.valid?

    Ledger.post do |ledger|
      order.locked_amount = order.amount_to_lock
      order.save!
      ledger.lock(@user.account_for(order.locked_asset), order.locked_amount, order)
      EngineCommand.create!(market: @market, order:, kind: "place")
    end
    order
  rescue Ledger::InsufficientFunds
    order.errors.add(:base, "insufficient #{order.locked_asset.code} balance")
    order
  end
end
```
Lưu lệnh, lock tiền, tạo command: cả 3 nằm trong **một transaction**. Không đủ tiền thì không có lệnh nào được tạo, và không bao giờ có lệnh đã lock tiền mà engine không biết.

```ruby
# app/services/cancel_order.rb

class CancelOrder
  def self.call(order)
    return false unless order.active?

    EngineCommand.create!(market: order.market, order:, kind: "cancel")
    true
  end
end
```
Hủy lệnh cũng đi qua hàng đợi. Lý do: lệnh có thể đang được khớp ngay lúc người dùng bấm hủy. Chỉ engine mới biết chắc lệnh còn bao nhiêu chưa khớp, nên để engine quyết định.

#### Controller

```ruby
# app/controllers/orders_controller.rb

class OrdersController < ApplicationController
  before_action :authenticate!

  def index
    orders = current_user.orders.includes(:market).order(id: :desc).limit(100)
    orders = orders.where(status: params[:status]) if params[:status]
    render json: orders.map(&:as_api)
  end

  def show
    render json: current_user.orders.find(params[:id]).as_api
  end

  def create
    market = Market.find_by!(symbol: params.require(:market))
    order = PlaceOrder.call(user: current_user, market:, params: {
      side: params[:side], ord_type: params[:type], time_in_force: params[:time_in_force] || "gtc",
      price: decimal_param(:price), quantity: decimal_param(:quantity), quote_amount: decimal_param(:quote_amount)
    })

    if order.persisted?
      render json: order.as_api, status: :accepted
    else
      render json: { errors: order.errors.full_messages }, status: :unprocessable_content
    end
  end

  def destroy
    order = current_user.orders.find(params[:id])
    if CancelOrder.call(order)
      render json: order.as_api, status: :accepted
    else
      render json: { error: "order is #{order.status}" }, status: :unprocessable_content
    end
  end
end
```
Trả về <mark>202 Accepted</mark> chứ không phải <mark>201 Created</mark>: request đã được nhận, nhưng kết quả (khớp hay không) sẽ có sau.

```ruby
# config/routes.rb

resources :orders, only: %i[index show create destroy]
```

```ruby
# app/models/trade.rb

class Trade < ApplicationRecord
  belongs_to :market
  belongs_to :maker_order, class_name: "Order"
  belongs_to :taker_order, class_name: "Order"

  def as_api
    { id:, market: market.symbol, price:, quantity:, quote_quantity:, taker_side:, created_at: }
  end
end
```

#### Test

```sh
bin/rails db:migrate db:seed
export TOKEN=...   # token của alice ở bài trước
./api.sh POST /deposits '{"asset":"USDT","amount":"100000"}'
./api.sh POST /orders '{"market":"BTC_USDT","side":"buy","type":"limit","price":"60000","quantity":"0.5"}'
```
```json
{"id":1,"market":"BTC_USDT","side":"buy","type":"limit","time_in_force":"gtc","status":"pending","price":"60000.0","quantity":"0.5","quote_amount":null,"filled_quantity":"0.0","filled_quote":"0.0","average_price":null,"created_at":"..."}
```
```sh
./api.sh GET /balances
```
```json
[{"asset":"BTC","available":"1.5","locked":"0.0"},{"asset":"USDT","available":"70000.0","locked":"30000.0"}]
```
30000 USDT đã bị lock. Thử một lệnh sai bước giá và khối lượng:
```sh
./api.sh POST /orders '{"market":"BTC_USDT","side":"buy","type":"limit","price":"60000.005","quantity":"0.00001"}'
```
```json
{"errors":["Price must be a positive multiple of 0.01","Quantity must be a positive multiple of 0.0001"]}
```
Và một lệnh vượt quá số dư:
```sh
./api.sh POST /orders '{"market":"BTC_USDT","side":"buy","type":"limit","price":"60000","quantity":"10"}'
```
```json
{"errors":["insufficient USDT balance"]}
```

Lệnh hợp lệ đang nằm ở trạng thái <mark>pending</mark> và sẽ nằm đó mãi, vì chưa có ai xử lý hàng đợi. Bài tiếp theo chúng ta viết trái tim của sàn: matching engine.
