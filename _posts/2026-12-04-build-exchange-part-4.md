---
layout: post
title:  "273. Xây dựng sàn giao dịch (Matching engine)."
date:   2026-12-04 15:03:00 +0700
author: thach
categories: [Coding]
tags: [Ruby, Rails]
image: assets/images/post_273/exchange-matching.png
series: build-exchange
---
Matching engine là phần quyết định lệnh nào khớp với lệnh nào, ở giá nào. Bài này viết engine bằng **Ruby thuần**: không ActiveRecord, không database, chỉ dữ liệu trong RAM. Có 3 lý do:
- **Nhanh**: không có query nào trong lúc khớp lệnh.
- **Dễ test**: đưa vào một dãy lệnh, kiểm tra kết quả, không cần dựng DB.
- **Tất định (deterministic)**: cùng một dãy lệnh đầu vào luôn ra cùng một kết quả. Nhờ vậy khi worker khởi động lại, chỉ cần nạp lại các lệnh đang mở theo đúng thứ tự là có lại sổ lệnh y hệt.

Code đặt trong <mark>app/lib/matching/</mark>, Rails tự autoload thành module <mark>Matching</mark>.

#### Cấu trúc dữ liệu

Một lệnh nằm trên sổ chỉ cần vài thông tin:
```ruby
# app/lib/matching/book_order.rb

module Matching
  # Một lệnh đang nằm trên sổ lệnh. remaining là khối lượng còn lại chưa khớp.
  BookOrder = Struct.new(:id, :user_id, :side, :price, :remaining, keyword_init: true)
end
```

Các lệnh cùng giá gom thành một **price level**, xếp theo thứ tự đến trước:
```ruby
# app/lib/matching/price_level.rb

module Matching
  # Tất cả lệnh cùng một mức giá, xếp theo thứ tự đến trước (FIFO).
  class PriceLevel
    attr_reader :price, :orders, :total

    def initialize(price)
      @price = price
      @orders = []
      @total = 0
    end

    def push(order)
      @orders << order
      @total += order.remaining
    end

    def first = @orders.first
    def empty? = @orders.empty?

    # Giảm khối lượng của lệnh đầu hàng sau khi khớp
    def reduce_first(quantity)
      order = @orders.first
      order.remaining -= quantity
      @total -= quantity
      @orders.shift if order.remaining.zero?
      order
    end

    def delete(order)
      @orders.delete(order) && (@total -= order.remaining)
    end
  end
end
```
<mark>total</mark> được cập nhật dần mỗi lần thêm hay khớp, để lúc cần hiển thị sổ lệnh không phải cộng lại từng lệnh.

Sổ lệnh gồm 2 bên, mỗi bên có:
- một Hash <mark>giá => PriceLevel</mark> để tìm level theo giá trong O(1),
- một mảng giá **đã sắp xếp** để lấy giá tốt nhất: bên mua giảm dần (giá cao nhất đứng đầu), bên bán tăng dần (giá thấp nhất đứng đầu).

```ruby
# app/lib/matching/order_book.rb

module Matching
  # Sổ lệnh của một market.
  #   bids: lệnh mua, giá cao nhất đứng đầu
  #   asks: lệnh bán, giá thấp nhất đứng đầu
  # Mỗi bên gồm một Hash giá => PriceLevel và một mảng giá đã sắp xếp.
  class OrderBook
    def initialize
      @levels = { "buy" => {}, "sell" => {} }
      @prices = { "buy" => [], "sell" => [] } # buy: giảm dần, sell: tăng dần
      @orders = {} # id => BookOrder, để hủy lệnh nhanh
    end

    def add(order)
      raise ArgumentError, "order #{order.id} already in book" if @orders.key?(order.id)

      levels = @levels[order.side]
      level = levels[order.price] ||= begin
        insert_price(order.side, order.price)
        PriceLevel.new(order.price)
      end
      level.push(order)
      @orders[order.id] = order
    end

    def remove(id)
      order = @orders.delete(id) or return
      level = @levels[order.side][order.price]
      level.delete(order)
      delete_level(order.side, order.price) if level.empty?
      order
    end

    def include?(id) = @orders.key?(id)
    def size = @orders.size

    # Mức giá tốt nhất của một bên: buy => giá mua cao nhất, sell => giá bán thấp nhất
    def best(side)
      price = @prices[side].first
      price && @levels[side][price]
    end

    # Khớp `quantity` với lệnh đầu tiên của mức giá tốt nhất
    def fill_best(side, quantity)
      level = best(side)
      order = level.reduce_first(quantity)
      @orders.delete(order.id) if order.remaining.zero?
      delete_level(side, level.price) if level.empty?
      order
    end

    # [[giá, tổng khối lượng], ...] của `limit` mức giá tốt nhất
    def depth(side, limit = 20)
      @prices[side].first(limit).map { |p| [p, @levels[side][p].total] }
    end

    private

    def insert_price(side, price)
      prices = @prices[side]
      # tìm vị trí chèn bằng binary search để mảng luôn được sắp xếp
      index = if side == "buy"
        prices.bsearch_index { |p| p < price }
      else
        prices.bsearch_index { |p| p > price }
      end
      prices.insert(index || prices.size, price)
    end

    def delete_level(side, price)
      @levels[side].delete(price)
      prices = @prices[side]
      index = side == "buy" ? prices.bsearch_index { |p| p <= price } : prices.bsearch_index { |p| p >= price }
      prices.delete_at(index)
    end
  end
end
```
<mark>bsearch_index</mark> tìm vị trí chèn trong O(log n). Thao tác <mark>insert</mark> và <mark>delete_at</mark> trên mảng vẫn tốn O(n) vì phải dời phần tử, nhưng số mức giá thường chỉ vài trăm tới vài nghìn nên không đáng kể. Sàn thật hay dùng cây cân bằng (red-black tree) hoặc mảng đánh số theo tick để mọi thao tác đều nhanh. Với series này, mảng sắp xếp là đủ và dễ đọc hơn nhiều.

<mark>@orders</mark> là chỉ mục theo id, giúp hủy lệnh không phải duyệt cả sổ.

#### Engine

```ruby
# app/lib/matching/engine.rb

module Matching
  # Lệnh mới đưa vào engine
  Incoming = Struct.new(:id, :user_id, :side, :ord_type, :time_in_force, :price, :quantity, :quote_amount,
                        keyword_init: true) do
    def limit? = ord_type == "limit"
    def buy? = side == "buy"
  end

  # Một lần khớp giữa lệnh mới (taker) và một lệnh trên sổ (maker)
  Fill = Struct.new(:maker_id, :maker_user_id, :taker_id, :price, :quantity, :maker_done, keyword_init: true)

  # Kết quả xử lý một lệnh mới.
  #   status: "open"      -> phần còn lại được đưa lên sổ lệnh
  #           "filled"    -> khớp hết
  #           "cancelled" -> phần còn lại bị hủy (IOC, market hết thanh khoản, tự khớp)
  Result = Struct.new(:fills, :status, :remaining, :reason, keyword_init: true)

  class Engine
    attr_reader :book

    def initialize(lot_size:, book: OrderBook.new)
      @lot_size = lot_size
      @book = book
    end

    # Khôi phục sổ lệnh từ DB khi khởi động
    def restore(order) = @book.add(order)

    def cancel(id) = @book.remove(id)

    def place(o)
      maker_side = o.buy? ? "sell" : "buy"
      remaining = o.quantity           # nil với market buy theo số tiền
      budget = o.quote_amount          # chỉ có với market buy
      fills = []
      reason = nil

      while (level = @book.best(maker_side))
        if o.limit? && !crosses?(o, level.price)
          reason = :no_cross
          break
        end

        maker = level.first
        if maker.user_id == o.user_id
          # Self-trade prevention: không cho một người tự khớp lệnh của chính mình
          reason = :self_trade
          break
        end

        quantity = [maker.remaining, remaining || affordable(budget, level.price)].min
        if quantity <= 0
          reason = :budget_exhausted
          break
        end

        @book.fill_best(maker_side, quantity)
        fills << Fill.new(maker_id: maker.id, maker_user_id: maker.user_id, taker_id: o.id,
                          price: level.price, quantity:, maker_done: maker.remaining.zero?)
        remaining -= quantity if remaining
        budget -= quantity * level.price if budget

        if remaining&.zero?
          reason = :filled
          break
        end
      end
      reason ||= :no_liquidity

      status =
        if reason == :filled || (reason == :budget_exhausted && fills.any?)
          "filled"
        elsif o.limit? && o.time_in_force == "gtc" && reason != :self_trade
          # Lệnh limit GTC chưa khớp hết: phần còn lại nằm chờ trên sổ lệnh
          @book.add(BookOrder.new(id: o.id, user_id: o.user_id, side: o.side, price: o.price, remaining:))
          "open"
        else
          "cancelled"
        end

      Result.new(fills:, status:, remaining:, reason:)
    end

    private

    # Lệnh mua khớp được khi giá mua >= giá bán, và ngược lại
    def crosses?(o, price) = o.buy? ? o.price >= price : o.price <= price

    # Với market buy: số tiền còn lại mua được bao nhiêu (làm tròn xuống theo lot size)
    def affordable(budget, price)
      ((budget / price) / @lot_size).floor * @lot_size
    end
  end
end
```

Vòng lặp trong <mark>place</mark> làm đúng quy tắc price-time priority:
1. Lấy mức giá tốt nhất **bên kia** (lệnh mua thì xem bên bán và ngược lại).
2. Nếu là lệnh limit mà giá không còn "chạm" nhau (mua 59000 nhưng bán thấp nhất là 60000) thì dừng.
3. Lấy lệnh **đến sớm nhất** ở mức giá đó, khớp khối lượng nhỏ hơn trong 2 lệnh, **ở giá của maker**.
4. Lặp lại tới khi lệnh mới khớp hết, hoặc hết thứ để khớp.

Sau vòng lặp, phần còn lại của lệnh được xử lý tùy loại:

| Lệnh | Còn dư thì |
|---|---|
| Limit GTC | Đưa lên sổ lệnh, chờ người khác tới khớp (status <mark>open</mark>) |
| Limit IOC | Hủy (status <mark>cancelled</mark>) |
| Market | Hủy. Lệnh market không bao giờ nằm chờ |

Vài chi tiết đáng chú ý:
- **Self-trade prevention.** Nếu lệnh đầu tiên bên kia là của chính người đặt, engine dừng và hủy lệnh mới. Không có bước này, một người có thể tự mua tự bán với chính mình để tạo khối lượng giao dịch ảo (wash trading). Sàn thật có nhiều chế độ: hủy lệnh mới, hủy lệnh cũ, hoặc hủy cả hai. Ở đây chọn cách đơn giản nhất.
- **Market buy theo số tiền.** Mỗi vòng, <mark>affordable</mark> tính số tiền còn lại mua được bao nhiêu ở mức giá hiện tại, làm tròn xuống theo lot size. Khi không đủ tiền mua thêm một lot nữa thì coi như lệnh đã khớp xong (<mark>budget_exhausted</mark>), số tiền lẻ còn lại sẽ được trả về ví.
- **Engine không đụng tới tiền.** Nó chỉ trả về danh sách <mark>Fill</mark> (ai khớp với ai, giá nào, bao nhiêu). Chuyển tiền là việc của bài sau.

#### Test

Engine không cần database nên test chạy rất nhanh:

```ruby
# spec/matching/engine_spec.rb

require "rails_helper"

RSpec.describe Matching::Engine do
  subject(:engine) { described_class.new(lot_size: BigDecimal("0.0001")) }

  def d(value) = BigDecimal(value.to_s)

  def limit(id, side, price, quantity, user_id: id, tif: "gtc")
    Matching::Incoming.new(id:, user_id:, side:, ord_type: "limit", time_in_force: tif,
                           price: d(price), quantity: d(quantity))
  end

  def market_buy(id, amount, user_id: id)
    Matching::Incoming.new(id:, user_id:, side: "buy", ord_type: "market", time_in_force: "ioc",
                           quote_amount: d(amount))
  end

  it "matches at the maker's price" do
    engine.place(limit(1, "sell", 100, 1))
    result = engine.place(limit(2, "buy", 105, 1))

    expect(result.status).to eq "filled"
    expect(result.fills.map { [it.maker_id, it.price, it.quantity] }).to eq [[1, d(100), d(1)]]
    expect(engine.book.size).to eq 0
  end

  it "follows price-time priority" do
    engine.place(limit(1, "sell", 101, 1)) # giá tệ hơn
    engine.place(limit(2, "sell", 100, 1)) # giá tốt nhất, đến trước
    engine.place(limit(3, "sell", 100, 1)) # giá tốt nhất, đến sau

    result = engine.place(limit(4, "buy", 101, 2.5))

    expect(result.fills.map(&:maker_id)).to eq [2, 3, 1]
    expect(result.fills.last.quantity).to eq d(0.5)
    expect(result.status).to eq "filled"
    expect(engine.book.depth("sell")).to eq [[d(101), d(0.5)]]
  end

  it "rests the remainder of a partially filled limit order" do
    engine.place(limit(1, "sell", 100, 1))
    result = engine.place(limit(2, "buy", 100, 3))

    expect(result.status).to eq "open"
    expect(result.remaining).to eq d(2)
    expect(engine.book.depth("buy")).to eq [[d(100), d(2)]]
  end

  it "cancels the remainder of an IOC order" do
    engine.place(limit(1, "sell", 100, 1))
    result = engine.place(limit(2, "buy", 100, 3, tif: "ioc"))

    expect(result.status).to eq "cancelled"
    expect(result.fills.sum(&:quantity)).to eq d(1)
    expect(engine.book.size).to eq 0
  end

  it "spends a market buy budget across levels and stops at the lot size" do
    engine.place(limit(1, "sell", 100, 1))
    engine.place(limit(2, "sell", 200, 1))

    result = engine.place(market_buy(3, 150)) # 100 cho 1 BTC đầu, 50 còn lại mua được 0.25 BTC

    expect(result.fills.map { [it.price, it.quantity] }).to eq [[d(100), d(1)], [d(200), d(0.25)]]
    expect(result.status).to eq "filled"
  end

  it "prevents self-trade by cancelling the incoming order" do
    engine.place(limit(1, "sell", 100, 1, user_id: 9))
    result = engine.place(limit(2, "buy", 100, 1, user_id: 9))

    expect(result.fills).to be_empty
    expect(result.status).to eq "cancelled"
    expect(engine.book.depth("sell")).to eq [[d(100), d(1)]]
  end

  it "removes cancelled orders and empty price levels" do
    engine.place(limit(1, "buy", 100, 1))
    engine.place(limit(2, "buy", 99, 1))

    engine.cancel(1)

    expect(engine.book.best("buy").price).to eq d(99)
    expect(engine.cancel(1)).to be_nil
  end
end
```
```sh
bundle exec rspec spec/matching
```
```
.........

Finished in 0.03138 seconds (files took 1.2 seconds to load)
9 examples, 0 failures
```
(Bản đầy đủ có thêm vài case như market sell hết thanh khoản, lệnh limit nằm chờ khi không có gì để khớp.)

Test "follows price-time priority" là test quan trọng nhất: 2 lệnh bán cùng giá 100 thì lệnh đến trước (id 2) được khớp trước lệnh đến sau (id 3), và lệnh giá 101 chỉ được khớp sau khi mức giá 100 đã hết.

Engine đã chạy được trong RAM. Bài tiếp theo sẽ đặt nó vào một worker: đọc hàng đợi, khớp lệnh, rồi chuyển tiền giữa người mua và người bán.
