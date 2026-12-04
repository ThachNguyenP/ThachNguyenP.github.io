---
layout: post
title:  "280. Xây dựng sàn giao dịch (Futures vĩnh cửu: đòn bẩy, funding, thanh lý)."
date:   2026-12-04 15:10:00 +0700
author: thach
categories: [Coding]
tags: [Ruby, Rails, Investing]
image: assets/images/post_280/exchange-futures.png
series: build-exchange
---
Trên các sàn crypto lớn, khối lượng giao dịch futures thường gấp nhiều lần spot. Lý do rất đơn giản: với 100 USDT, futures cho phép mở vị thế trị giá 1 000, 10 000 USDT, long hay short đều được, không cần đi vay ai. Bài này làm loại phổ biến nhất: **hợp đồng vĩnh cửu** (<mark>perpetual futures</mark>) BTCUSDT_PERP, ký quỹ bằng USDT, cross margin.

#### Futures khác spot ở đâu

Mua BTC trên spot là mua BTC thật, tiền đổi lấy coin. Futures thì **không có BTC nào được giao**. Người mua và người bán ký với nhau một hợp đồng về **giá**: giá BTC lên thì bên long được tiền, bên short mất tiền, và ngược lại. Mỗi bên chỉ cần đặt cọc một khoản nhỏ gọi là **ký quỹ** (margin).

| | Spot | Futures |
|---|---|---|
| Mua bán | Tài sản thật | Hợp đồng theo giá |
| Kiếm tiền khi giá giảm | Không (trừ khi vay margin) | Có, mở vị thế short |
| Tiền cần có | Toàn bộ giá trị | Giá trị / đòn bẩy |
| Rủi ro lớn nhất | Giá về 0 | Bị thanh lý, mất hết ký quỹ |

Các khái niệm, với ví dụ long 0.1 BTC ở giá 60 000, đòn bẩy 10x:
- **Vị thế** (<mark>position</mark>): <mark>size</mark> = 0.1 (dương là long, âm là short), <mark>entry price</mark> = 60 000.
- **Giá trị vị thế** (notional): 0.1 × 60 000 = 6 000 USDT.
- **Ký quỹ ban đầu** (initial margin): 6 000 / 10 = 600 USDT. Đây là số tiền phải có để mở vị thế.
- **Lãi/lỗ chưa chốt** (unrealized PnL): size × (giá hiện tại - entry). Giá lên 61 000 thì lãi 0.1 × 1 000 = 100 USDT, tức +16.7% trên 600 ký quỹ. Đòn bẩy 10x nhân lãi lên 10 lần, và **nhân lỗ lên 10 lần**.
- **Ký quỹ duy trì** (maintenance margin): 0.5% giá trị vị thế. Tài khoản còn ít tiền hơn mức này thì bị thanh lý.

**Vĩnh cửu** nghĩa là hợp đồng không có ngày đáo hạn. Futures truyền thống đáo hạn vào một ngày cố định, khi đó giá futures buộc phải bằng giá spot. Hợp đồng vĩnh cửu không có ngày đó, nên cần một cơ chế khác kéo giá futures bám theo giá spot: **funding**, sẽ nói ở dưới.

#### Market vĩnh cửu

Market có thêm <mark>kind</mark> = <mark>perpetual</mark> và một <mark>index_market</mark>: market spot dùng làm giá tham chiếu. Phí futures thấp hơn spot nhiều, vì khối lượng lớn hơn nhiều.

```ruby
# db/seeds.rb

Market.find_or_create_by!(symbol: "BTCUSDT_PERP") do |m|
  m.kind = "perpetual"
  m.base_asset = btc
  m.quote_asset = usdt
  m.index_market = spot["BTC_USDT"]
  m.tick_size = "0.1"
  m.lot_size = "0.001"
  m.min_notional = "5"
  m.maker_fee_rate = "0.0002"
  m.taker_fee_rate = "0.0005"
end
```

#### Mark price

Lãi lỗ và thanh lý **không tính theo giá khớp gần nhất của chính market futures**, mà theo <mark>mark price</mark>. Lý do: sổ lệnh futures có thể mỏng, một lệnh lớn đập giá xuống 5% trong 1 giây là đủ thanh lý hàng loạt người dùng, rồi giá lại hồi về. Mark price lấy từ giá spot, khó thao túng hơn nhiều.

```ruby
# app/models/market.rb

def last_price = trades.order(id: :desc).pick(:price)

# Giá đánh dấu (mark price) dùng để tính lãi lỗ chưa chốt và thanh lý.
# Lấy theo giá spot (index) để một người không thể đẩy giá futures lên xuống mà gây thanh lý hàng loạt.
def mark_price = (index_market&.last_price || last_price)
```
Sàn thật tính index từ giá spot của nhiều sàn khác nhau (Binance, Coinbase, OKX...), và mark price còn cộng thêm phần chênh lệch trung bình giữa futures và spot. Ở đây dùng giá spot BTC_USDT của chính sàn mình cho đơn giản.

#### Vị thế

```ruby
# app/models/position.rb

# Vị thế futures của một user trên một market (one-way mode: mỗi market một vị thế).
# size > 0: long, size < 0: short.
class Position < ApplicationRecord
  MAINTENANCE_RATE = BigDecimal("0.005") # ký quỹ duy trì 0.5% giá trị vị thế
  MAX_LEVERAGE = 100

  belongs_to :user
  belongs_to :market

  validates :leverage, numericality: { only_integer: true, in: 1..MAX_LEVERAGE }

  scope :open, -> { where.not(size: 0) }

  def long? = size.positive?
  def notional(price) = size.abs * price
  def unrealized_pnl(mark) = size * (mark - entry_price)
  def initial_margin = size.abs * entry_price / leverage
  def maintenance_margin(mark) = notional(mark) * MAINTENANCE_RATE
end
```

<mark>One-way mode</mark>: mỗi market chỉ có một vị thế. Đang long 0.1 mà bán 0.3 thì vị thế thành short 0.2. Sàn thật còn có <mark>hedge mode</mark>, cho giữ long và short cùng lúc.

Công thức <mark>size × (mark - entry)</mark> đúng cho cả 2 chiều: short (size âm) lãi khi mark < entry.

#### Ví futures: cross margin

Ví futures chỉ giữ USDT. Mọi vị thế dùng chung ví này làm ký quỹ.

```ruby
# app/services/futures_account.rb

# Tình trạng ví futures của một user (cross margin: mọi vị thế dùng chung một ví USDT).
#
#   equity      = tiền mặt + lãi/lỗ chưa chốt
#   used margin = ký quỹ ban đầu của các vị thế = giá trị lúc mở / đòn bẩy
#   free margin = tiền còn dùng được để mở lệnh mới
#   bị thanh lý khi equity < ký quỹ duy trì (maintenance margin)
class FuturesAccount
  def initialize(user)
    @user = user
    @usdt = Asset.find_by!(code: "USDT")
  end

  def cash_account = @user.account_for(@usdt, "futures")

  def summary
    cash = cash_account
    rows = @user.positions.open.includes(market: :index_market).map { |p| [p, p.market.mark_price] }

    upnl = rows.sum(BigDecimal(0)) { |p, mark| mark ? p.unrealized_pnl(mark) : 0 }
    used = rows.sum(BigDecimal(0)) { |p, _| p.initial_margin }
    maintenance = rows.sum(BigDecimal(0)) { |p, mark| mark ? p.maintenance_margin(mark) : 0 }
    equity = cash.total + upnl

    {
      cash: cash.total, order_margin: cash.locked, unrealized_pnl: upnl, equity:,
      used_margin: used, maintenance_margin: maintenance,
      # lãi chưa chốt không được dùng để mở thêm lệnh, lỗ chưa chốt thì bị trừ
      free_margin: cash.available + [upnl, 0].min - used,
      margin_ratio: equity.positive? ? (maintenance / equity) : nil,
      positions: rows
    }
  end

  def liquidatable?(s = summary) = s[:positions].any? && s[:equity] < s[:maintenance_margin]
end
```

Có một điểm khác hẳn spot và margin: **mở vị thế không trừ tiền**. Ký quỹ ban đầu chỉ là con số dùng để tính <mark>free_margin</mark>. Tiền mặt (<mark>cash</mark>) chỉ thay đổi khi trả phí, khi **chốt** lãi lỗ, và khi trả/nhận funding.

Vì lỗ được trừ thẳng vào tiền mặt lúc chốt, tiền mặt **có thể âm** khi lỗ vượt quá ký quỹ. Account ví futures được tạo với <mark>allow_negative = true</mark>, và check constraint ở bài 9 là <mark>allow_negative OR available >= 0</mark>. Rủi ro ở ví này được kiểm soát bằng thanh lý, không phải bằng constraint.

#### Đặt lệnh: giữ ký quỹ cho lệnh

Lệnh futures chưa khớp vẫn phải giữ tiền, không thì một người đặt 100 lệnh, mỗi lệnh dùng hết toàn bộ số dư. Số tiền giữ cho mỗi đơn vị khối lượng là <mark>lock_unit</mark> = giá × (1 / đòn bẩy + phí taker):

```ruby
# app/services/place_order.rb

def call
  order = @user.orders.new(market: @market, status: "pending", wallet: "spot", **@params.compact)
  order.wallet = "futures" if @market.perpetual?
  # ...
end

# Futures: giữ ký quỹ ban đầu + phí cho lệnh, theo đòn bẩy của vị thế
def prepare_futures(order)
  position = @user.positions.find_or_create_by!(market: @market)
  order.leverage = position.leverage
  order.lock_unit = 0
  order.locked_amount = 0
  return if order.reduce_only || order.liquidation # lệnh giảm vị thế không cần ký quỹ thêm

  mark = @market.mark_price
  return "market has no price yet" unless mark

  lock_price = order.limit? ? order.price : (order.stop_price || mark) * (1 + Settlement::PRICE_PROTECTION)
  order.lock_unit = (lock_price * (BigDecimal(1) / order.leverage + @market.taker_fee_rate)).round(@market.quote_asset.precision, :up)
  order.locked_amount = order.lock_unit * order.quantity

  free = FuturesAccount.new(@user).summary[:free_margin]
  "insufficient margin: need #{order.locked_amount.to_s('F')}, free #{free.round(2).to_s('F')}" if order.locked_amount > free
end
```
Lệnh limit mua 0.1 BTC giá 60 000, đòn bẩy 10x: lock_unit = 60 000 × (0.1 + 0.0005) = 6 030, lock 603 USDT. Khi khớp, phần lock được trả lại, và vị thế bắt đầu "chiếm" 600 USDT ký quỹ trong <mark>free_margin</mark>.

Model <mark>Order</mark> có thêm vài quy tắc: lệnh futures luôn lock USDT (kể cả lệnh bán), luôn dùng ví futures, và <mark>reduce_only</mark> chỉ dành cho lệnh market:

```ruby
# app/models/order.rb

# Tài sản bị lock khi đặt lệnh.
# Spot: lệnh mua lock quote (USDT), lệnh bán lock base (BTC). Futures: luôn lock USDT làm ký quỹ.
def locked_asset = futures? || buy? ? market.quote_asset : market.base_asset

def validate_wallet
  return unless market

  if market.perpetual?
    errors.add(:wallet, "must be futures for perpetual markets") unless wallet == "futures"
    errors.add(:reduce_only, "is only supported for market orders") if reduce_only && limit?
  else
    errors.add(:wallet, "must be spot or margin") unless wallet.in?(%w[spot margin])
    errors.add(:reduce_only, "is only for futures") if reduce_only
  end
  # ...
end
```

Đòn bẩy được lưu trên vị thế, mỗi market một mức:

```ruby
# app/controllers/positions_controller.rb

# PUT /positions/BTCUSDT_PERP/leverage { leverage: 20 }
def leverage
  market = Market.find_by!(symbol: params[:symbol], kind: "perpetual")
  position = current_user.positions.find_or_create_by!(market:)
  if position.update(leverage: params[:leverage].to_i)
    render json: position.as_api
  else
    render json: { errors: position.errors.full_messages }, status: :unprocessable_content
  end
end
```

#### Bảo vệ giá cho lệnh market

Lệnh market trên sổ lệnh mỏng có thể khớp ở những mức giá rất xa. Với đòn bẩy cao, điều đó có thể gây lỗ ngay lập tức. Các sàn futures giới hạn lệnh market chỉ được khớp trong một khoảng quanh mark price. Ở đây là 5%: lệnh market được chuyển thành lệnh limit IOC với giá giới hạn.

```ruby
# app/services/settlement.rb

PRICE_PROTECTION = BigDecimal("0.05")     # lệnh market futures không khớp xa quá 5% so với mark price

def execute(order)
  if @market.perpetual?
    return cancel_now(order) if order.reduce_only && !cap_reduce_only(order)

    protect_price(order) if order.market?
  end

  result = @engine.place(incoming(order))
  # ... thanh toán các fill như bài 5
end

# Lệnh market futures được đổi thành limit IOC với giá bảo vệ:
# mua không cao hơn mark price + 5%, bán không thấp hơn mark price - 5%
def protect_price(order)
  mark = @market.mark_price || @last_price
  return unless mark

  limit = order.buy? ? mark * (1 + PRICE_PROTECTION) : mark * (1 - PRICE_PROTECTION)
  order.price = (limit / @market.tick_size).floor * @market.tick_size
end

def incoming(order)
  # lệnh market futures đã có giá bảo vệ => đưa vào engine như limit IOC
  protected = order.futures? && order.market? && order.price
  Matching::Incoming.new(id: order.id, user_id: order.user_id, side: order.side,
                         ord_type: protected ? "limit" : order.ord_type,
                         time_in_force: protected ? "ioc" : order.time_in_force,
                         price: order.price, quantity: order.quantity, quote_amount: order.quote_amount)
end
```
Matching engine ở bài 4 không cần sửa gì: với engine, đây chỉ là một lệnh limit IOC.

#### Reduce-only

Lệnh <mark>reduce_only</mark> chỉ được **giảm** vị thế, không được mở chiều ngược lại. Đặt stop-loss "bán 0.5 BTC" trong khi vị thế chỉ còn 0.1 thì chỉ bán 0.1. Vị thế đã đóng thì lệnh bị hủy. Đây là cờ không thể thiếu khi đặt stop-loss / take-profit cho futures, và lệnh thanh lý cũng dùng nó.

```ruby
# app/services/settlement.rb

# Lệnh reduce-only chỉ được giảm vị thế, không được mở chiều ngược lại
def cap_reduce_only(order)
  size = position(order.user_id).size
  return false unless (order.sell? && size.positive?) || (order.buy? && size.negative?)

  order.quantity = [order.quantity, size.abs].min
  true
end
```
Việc cắt khối lượng làm ở worker, lúc lệnh thực sự được xử lý, chứ không phải ở API. Từ lúc đặt tới lúc xử lý, vị thế có thể đã thay đổi.

#### Thanh toán futures

Mỗi lần khớp, không có BTC nào chuyển đi. Chỉ có 3 việc: trả lại ký quỹ đã giữ cho lệnh, thu phí, và cập nhật vị thế.

```ruby
# app/services/settlement.rb

# Futures không giao BTC. Mỗi lần khớp chỉ thay đổi vị thế của 2 bên,
# trả lại ký quỹ đã giữ cho lệnh, thu phí và chốt lãi lỗ nếu vị thế bị giảm.
def settle_futures(fill, maker, taker)
  buyer, seller = taker.buy? ? [taker, maker] : [maker, taker]
  quantity = fill.quantity
  notional = fill.price * quantity

  buyer_fee = @quote.floor(notional * fee_rate(buyer, taker))
  seller_fee = @quote.floor(notional * fee_rate(seller, taker))
  trade = create_trade(fill, maker, taker, buyer_fee, seller_fee)

  apply_position(buyer, quantity, fill.price, buyer_fee, trade)
  apply_position(seller, -quantity, fill.price, seller_fee, trade)
  add_filled(buyer, seller, quantity, notional)
end

def apply_position(order, signed_qty, price, fee, trade)
  cash = account(order.user_id, @quote, "futures")

  # 1. Phần ký quỹ đã giữ cho khối lượng vừa khớp được trả lại tiền mặt
  release = [order.lock_unit.to_d * signed_qty.abs, order.locked_amount].min
  if release.positive?
    @ledger.unlock(cash, release, order)
    order.locked_amount -= release
  end

  # 2. Phí giao dịch, và phí thanh lý nếu đây là lệnh thanh lý
  transfer(cash, account(@fees.id, @quote), fee, :fee, trade)
  if order.liquidation
    transfer(cash, account(@insurance.id, @quote), @quote.floor(price * signed_qty.abs * LIQUIDATION_FEE_RATE), :liquidation_fee, trade)
  end

  # 3. Cập nhật vị thế: phần ngược chiều thì đóng (chốt lãi lỗ), phần còn lại thì mở thêm
  position = position(order.user_id)
  closing = position.size.nonzero? && position.size.positive? != signed_qty.positive? ? [signed_qty.abs, position.size.abs].min : 0

  if closing.positive?
    direction = position.size.positive? ? 1 : -1
    pnl = ((price - position.entry_price) * closing * direction).round(@quote.precision, :floor)
    # Lãi lấy từ futures pool, lỗ trả vào futures pool (pool là đối ứng của mọi vị thế đang mở)
    transfer(account(@futures_pool.id, @quote, "futures"), cash, pnl, :realized_pnl, trade)
    position.realized_pnl += pnl
    position.size -= direction * closing
    position.entry_price = 0 if position.size.zero?
  end

  opening = signed_qty.abs - closing
  if opening.positive?
    new_size = position.size + (signed_qty.positive? ? opening : -opening)
    position.entry_price = ((position.entry_price * position.size.abs + price * opening) / new_size.abs).round(10)
    position.size = new_size
  end

  position.save!
  @events << [:position, position]
end

def position(user_id)
  @positions[user_id] ||= Position.find_or_create_by!(user_id:, market: @market)
end
```

Một lần khớp có thể vừa đóng vừa mở: đang long 0.1, bán 0.3 thì đóng 0.1 (chốt lãi lỗ) và mở short 0.2 ở giá khớp. Mở thêm cùng chiều thì entry price là **giá trung bình có trọng số**: long 0.1 ở 60 000, mua thêm 0.1 ở 62 000 thì entry = 61 000.

#### Futures pool: tiền lãi lấy từ đâu

Khi alice chốt lãi 100 USDT, 100 USDT đó từ đâu ra? Về bản chất là từ **người đang giữ vị thế ngược chiều**. Nhưng người đó có thể chưa đóng vị thế, nên chưa thể trừ tiền của họ.

Giải pháp ở đây là một tài khoản hệ thống <mark>futures_pool</mark>, làm **đối ứng** cho mọi khoản lãi lỗ đã chốt: lãi thì pool trả, lỗ thì trả vào pool. Pool có thể âm, khi người thắng đã chốt lãi còn người thua vẫn đang giữ vị thế. Nó sẽ cân bằng lại khi người thua đóng vị thế (hoặc bị thanh lý).

Có một bất biến rất đẹp: vì mỗi lần khớp đều tạo ra một bên long và một bên short bằng nhau,

```
Σ size của mọi vị thế                = 0
futures pool + Σ (size × entry price) = 0   (không tính funding và sai số làm tròn)
```
Bất biến thứ hai cho biết: nếu tất cả vị thế đang mở được đóng ở cùng một giá bất kỳ, pool sẽ về đúng 0. Nói cách khác, **sàn không thắng cũng không thua** trong cuộc chơi long/short, sàn chỉ thu phí.

#### Ví dụ bằng số

Giá index (BTC_USDT spot) = 60 000. Phí maker 0.02%, taker 0.05%.

| Bước | alice | bob | carol | futures pool |
|---|---|---|---|---|
| Ban đầu | 10 000 | 10 000 | 10 000 | 0 |
| alice đặt limit mua 0.1 @ 60 000 (10x) | lock 603 | | | |
| bob market bán 0.1, khớp với alice | long 0.1 @ 60 000, phí maker -1.2 | short 0.1 @ 60 000, phí taker -3 | | |
| carol đặt limit mua 0.1 @ 61 000 (10x) | | | lock 613.05 | |
| alice market bán 0.1 reduce-only, khớp với carol | chốt lãi **+100**, phí taker -3.05 | | long 0.1 @ 61 000 | **-100** |
| Tiền mặt | 10 095.75 | 9 997 | 9 998.78 | -100 |

Pool đang -100, còn 2 vị thế mở: bob short 0.1 @ 60 000 và carol long 0.1 @ 61 000. Σ size × entry = -6 000 + 6 100 = 100, cộng pool = 0. Đúng như bất biến.

Lưu ý trade cuối khớp ở 61 000 nhưng mark price vẫn là 60 000 (giá spot không đổi). Lúc này bob có lãi chưa chốt 0, chứ không phải -100. Mark price bảo vệ bob khỏi việc giá futures bị đẩy lệch khỏi giá spot.

#### Funding: kéo giá futures về giá spot

Hợp đồng vĩnh cửu không bao giờ đáo hạn, vậy cái gì giữ cho giá BTCUSDT_PERP không chạy lệch xa giá BTC thật? Câu trả lời là **funding**: định kỳ (thường mỗi 8 giờ), một bên trả tiền cho bên kia.

- Futures đắt hơn spot (nhiều người muốn long): **long trả cho short**. Giữ long tốn tiền, nên bớt người long, giá futures giảm về spot.
- Futures rẻ hơn spot: **short trả cho long**.

```
funding rate = (giá futures - giá index) / giá index, chặn trong khoảng ±0.3%
tiền funding = size × giá index × funding rate   (dương: người giữ vị thế trả, âm: được nhận)
```

```ruby
# app/services/risk_engine.rb

FUNDING_EVERY = ENV.fetch("FUNDING_INTERVAL", "60").to_i # sàn thật: 8 giờ. Demo: 60 giây cho dễ thấy
MAX_FUNDING_RATE = BigDecimal("0.003")

def funding_due?(market) = market.funded_at.nil? || Time.current - market.funded_at >= FUNDING_EVERY

# Funding: giữ giá futures bám sát giá spot.
# Futures đắt hơn spot (premium > 0) => long trả cho short, để bớt người muốn long. Và ngược lại.
def fund(market)
  index = market.index_market&.last_price
  last = market.last_price
  return market.update!(funded_at: Time.current) unless index && last

  rate = ((last - index) / index).clamp(-MAX_FUNDING_RATE, MAX_FUNDING_RATE).round(8)
  pool = User.futures_pool.account_for(@usdt, "futures")
  positions = market.positions.open.to_a
  Ledger.post do |l|
    positions.each do |p|
      amount = (p.size * index * rate).round(@usdt.precision) # dương: người giữ vị thế trả, âm: được nhận
      l.add(p.user.account_for(@usdt, "futures"), :available, -amount, :funding, market)
      l.add(pool, :available, amount, :funding, market)
    end
  end
  market.update!(funding_rate: rate, funded_at: Time.current)
  log "funding #{market.symbol}: rate #{(rate * 100).round(4)}%, #{positions.size} positions"
end
```
Funding đi qua pool nhưng tổng bằng 0 (vì Σ size = 0): long trả bao nhiêu thì short nhận bấy nhiêu. **Sàn không lấy phần nào của funding.**

Ví dụ: futures khớp ở 60 300, spot 60 000, premium 0.5%, bị chặn ở 0.3%. alice long 0.1 trả 0.1 × 60 000 × 0.3% = 18 USDT, bob short 0.1 nhận 18 USDT.

Sàn thật tính funding phức tạp hơn: lấy trung bình premium trong suốt 8 giờ (để không ai đẩy giá đúng thời điểm chốt funding), cộng thêm một phần lãi suất cố định nhỏ.

#### Thanh lý

Risk engine (bài 10) mỗi giây kiểm tra mọi user có vị thế:

```ruby
# app/services/risk_engine.rb

def futures_users = User.where(id: Position.open.select(:user_id))

# Equity < ký quỹ duy trì: hủy lệnh đang chờ và đóng mọi vị thế bằng lệnh market.
def check_futures(user)
  account = FuturesAccount.new(user)
  summary = account.summary
  return unless account.liquidatable?(summary)
  return if user.orders.where(wallet: "futures", liquidation: true, status: %w[pending open]).exists?

  log "futures liquidation for #{user.email}: equity #{summary[:equity].round(2)} < maintenance #{summary[:maintenance_margin].round(2)}"
  user.orders.where(wallet: "futures", status: %w[pending untriggered open]).each { CancelOrder.call(it) }
  summary[:positions].each do |position, _|
    liquidation_order(user, position.market, side: position.long? ? "sell" : "buy", ord_type: "market",
                                             quantity: position.size.abs, reduce_only: true)
  end
end

# Đã đóng hết vị thế mà tiền mặt vẫn âm (lỗ vượt quá ký quỹ): quỹ bảo hiểm bù vào
def cover_futures_bad_debt
  Account.where(wallet: "futures", asset: @usdt).where("available + locked < 0").includes(:user).find_each do |account|
    user = account.user
    next if user.email == User::SYSTEM[:futures_pool]
    next if user.positions.open.exists? || user.orders.where(wallet: "futures", status: %w[pending untriggered open]).exists?

    amount = -account.total
    Ledger.post do |l|
      l.add(User.insurance_fund.account_for(@usdt), :available, -amount, :bad_debt)
      l.add(account, :available, amount, :bad_debt)
    end
    log "futures bad debt #{amount.round(2)} USDT for #{user.email} covered by insurance fund"
  rescue Ledger::InsufficientFunds
    log "insurance fund cannot cover #{amount} USDT for #{user.email}" # sàn thật: auto-deleveraging (ADL)
  end
end
```

Lệnh thanh lý là lệnh market reduce-only, có cờ <mark>liquidation</mark> nên phải trả thêm phí thanh lý 0.5% vào quỹ bảo hiểm (xem <mark>apply_position</mark> ở trên).

Nếu quỹ bảo hiểm cũng không đủ, sàn thật dùng <mark>auto-deleveraging</mark> (ADL): **tự động đóng bớt vị thế của những người đang lãi nhiều nhất** ở bên ngược lại, để lấy lãi của họ bù vào. Người dùng bị ADL không làm gì sai, họ chỉ không may đứng ở phía bên kia của một vụ sập giá quá mạnh.

#### Giá thanh lý

Người dùng cần biết "giá đi tới đâu thì tôi bị thanh lý". Với cross margin, đó là mark price <mark>m</mark> làm cho equity bằng ký quỹ duy trì:

```
cash + size × (m - entry) + (lãi lỗ các vị thế khác) = |size| × m × 0.5% + (ký quỹ duy trì các vị thế khác)
```
Giải phương trình bậc nhất theo m:

```ruby
# app/services/futures_account.rb

# Giá thanh lý ước tính của một vị thế, giả sử các vị thế khác đứng yên:
# giải phương trình equity(m) = maintenance(m) theo mark price m
def self.liquidation_price(position, mark, summary)
  s = position.size
  other_maintenance = summary[:maintenance_margin] - position.maintenance_margin(mark)
  denominator = s - s.abs * Position::MAINTENANCE_RATE
  return if denominator.zero?

  price = (other_maintenance - summary[:equity] + s * mark) / denominator
  price.positive? ? price.round(2) : nil
end
```

Ví dụ: ví futures có 400 USDT, đòn bẩy 20x, long 0.1 BTC ở 60 000 (ký quỹ ban đầu 300, phí maker 1.2, tiền mặt còn 398.8).

```
398.8 + 0.1 × (m - 60 000) = 0.1 × m × 0.005
0.0995 × m = 5 601.2
m = 56 293.47
```

| Mark price | Lỗ chưa chốt | Equity | Ký quỹ duy trì | |
|---|---|---|---|---|
| 60 000 | 0 | 398.8 | 30 | |
| 56 500 | -350 | 48.8 | 28.25 | An toàn |
| 56 293.47 | -370.65 | 28.15 | 28.15 | Giá thanh lý |
| 56 000 | -400 | **-1.2** | 28 | Thanh lý |

Giá giảm 6.2% là mất sạch 400 USDT. Đòn bẩy 20x nghĩa là giá đi ngược 5% là mất gần hết ký quỹ.

Nếu giá rơi thẳng xuống 56 000 trước khi risk engine kịp chạy, lệnh thanh lý bán ở 56 000:
```
  398.8  tiền mặt
- 400    lỗ đã chốt
-   2.8  phí taker
-  28    phí thanh lý 0.5%
= -32    quỹ bảo hiểm bù vào, tiền mặt về 0
```

Với **cross margin**, giá thanh lý phụ thuộc vào **toàn bộ số tiền trong ví futures**. Lúc thử trên giao diện, tôi mở long 0.5 BTC đòn bẩy 50x với ví 10 000 USDT, giá thanh lý là 40 382: giá phải giảm 33% mới bị thanh lý, dù đòn bẩy là 50x. Chuyển 9 000 USDT ra ví spot thì giá thanh lý nhảy lên 58 514. Đòn bẩy chỉ quyết định **ký quỹ tối thiểu** để mở vị thế, còn rủi ro thật sự nằm ở **số tiền các bro để trong ví**. <mark>Isolated margin</mark> làm ngược lại: mỗi vị thế chỉ dùng đúng phần ký quỹ của nó, thanh lý thì chỉ mất phần đó.

#### Đối soát

Task đối soát ở bài 8 viết cho một market và một ví. Giờ có nhiều market dùng chung USDT, nhiều ví, có futures, nên phải viết lại: tiền lock gom theo <mark>(tài sản, ví)</mark>, kiểm tra thêm các bất biến futures. Mọi câu query chạy trong một transaction <mark>REPEATABLE READ</mark>, để đọc được một **snapshot** nhất quán trong khi sàn vẫn đang chạy.

```ruby
# lib/tasks/exchange.rake

namespace :exchange do
  desc "Đối soát: số dư khớp sổ cái, tiền lock khớp lệnh đang chờ, vị thế futures cân bằng"
  task check: :environment do
    ok = true
    report = ->(name, pass) { puts "#{pass ? "OK  " : "FAIL"} #{name}"; ok &&= pass }

    # Đọc mọi thứ trong cùng một snapshot, để kiểm tra được cả khi sàn đang chạy
    ActiveRecord::Base.transaction(isolation: :repeatable_read) do
      Asset.find_each do |asset|
        accounts = Account.where(asset:)
        deposits = LedgerEntry.where(account: accounts, kind: %w[deposit withdrawal]).sum(:amount)
        report.("#{asset.code}: tổng số dư mọi ví = tổng nạp - rút", accounts.sum("available + locked") == deposits)

        mismatched = accounts.reject do |a|
          sums = a.ledger_entries.group(:balance).sum(:amount)
          Ledger::BALANCES.all? { a.public_send(it) == sums.fetch(it.to_s, 0) }
        end
        report.("#{asset.code}: số dư từng tài khoản = tổng bút toán", mismatched.empty?)
      end

      # Tiền lock của mỗi (tài sản, ví) phải đúng bằng phần lock của các lệnh đang chờ
      expected = Hash.new(0)
      Order.where(status: %w[pending untriggered open]).includes(:market).find_each do |o|
        expected[[o.locked_asset.code, o.wallet]] += o.locked_amount
      end
      actual = Account.joins(:asset).where("locked <> 0").group("assets.code", :wallet).sum(:locked)
      (expected.keys | actual.keys).sort.each do |code, wallet|
        report.("#{code}/#{wallet}: tiền lock = lock của lệnh đang chờ", expected[[code, wallet]] == actual.fetch([code, wallet], 0))
      end

      Market.where(kind: "perpetual").find_each do |market|
        report.("#{market.symbol}: tổng vị thế long = tổng vị thế short", market.positions.sum(:size).zero?)
      end
      pool = User.futures_pool.accounts.sum("available + locked")
      funding = LedgerEntry.where(kind: "funding", account: User.futures_pool.accounts).sum(:amount)
      report.("futures pool = đối ứng của các vị thế đang mở (sai số làm tròn < 0.01)",
              (pool - funding + Position.sum("size * entry_price")).abs < BigDecimal("0.01"))
    end

    abort "reconciliation failed" unless ok
  end
end
```

Chạy sau khoảng 15 phút cho bot giao dịch trên 4 market, có stop-loss bị kích hoạt, một tài khoản margin và một tài khoản futures bị thanh lý:
```
OK   USDT: tổng số dư mọi ví = tổng nạp - rút
OK   USDT: số dư từng tài khoản = tổng bút toán
OK   BTC: tổng số dư mọi ví = tổng nạp - rút
OK   BTC: số dư từng tài khoản = tổng bút toán
OK   ETH: tổng số dư mọi ví = tổng nạp - rút
OK   ETH: số dư từng tài khoản = tổng bút toán
OK   SOL: tổng số dư mọi ví = tổng nạp - rút
OK   SOL: số dư từng tài khoản = tổng bút toán
OK   BTC/spot: tiền lock = lock của lệnh đang chờ
OK   ETH/spot: tiền lock = lock của lệnh đang chờ
OK   SOL/spot: tiền lock = lock của lệnh đang chờ
OK   USDT/futures: tiền lock = lock của lệnh đang chờ
OK   USDT/spot: tiền lock = lock của lệnh đang chờ
OK   BTCUSDT_PERP: tổng vị thế long = tổng vị thế short
OK   futures pool = đối ứng của các vị thế đang mở (sai số làm tròn < 0.01)
```

#### Test bất biến cho futures

Giống bài 8: bắn ngẫu nhiên 600 thao tác (lệnh limit, market, stop reduce-only, hủy lệnh, giá index dao động ±2%), xen kẽ funding và thanh lý, rồi kiểm tra các bất biến. Đòn bẩy để 10x đến 100x để chắc chắn có người bị thanh lý.

```ruby
# spec/services/invariants_spec.rb

RSpec.describe "futures invariants" do
  it "keeps money and positions balanced with random futures, stop and liquidation orders" do
    srand(RSpec.configuration.seed)
    fund(User.insurance_fund, usdt: 1_000_000)
    trade_at(60_000)
    users = Array.new(6) { user_with(futures: rand(500..20_000)) }
    users.each { it.positions.create!(market: perp, leverage: [10, 25, 50, 100].sample) }
    risk = RiskEngine.new

    600.times do |i|
      user = users.sample
      side = %w[buy sell].sample
      quantity = rand(1..300) * d("0.001")
      mid = market.last_price

      case rand(12)
      when 0..6 then try_place(user, side:, price: (mid + rand(-300..300)).round, quantity:, on: perp)
      when 7 then try_place(user, side:, type: "market", quantity:, on: perp, reduce_only: rand(2).zero?)
      when 8 then try_place(user, side:, type: "market", quantity:, on: perp, reduce_only: true,
                                  stop_price: (mid + (side == "sell" ? -1 : 1) * rand(50..500)).round)
      when 9
        order = user.orders.where(status: %w[open untriggered]).sample
        CancelOrder.call(order) if order
      else trade_at((mid * (1 + rand(-0.02..0.02))).round) # giá index dao động mạnh
      end
      run_engine if rand(3).zero?
      if (i % 5).zero?
        run_engine
        risk.fund(perp)
        risk.tick
      end
    end
    run_engine

    # 1. Tổng USDT trên mọi ví (kể cả futures pool có thể âm) đúng bằng tổng đã nạp
    accounts = Account.where(asset: usdt)
    expect(accounts.sum("available + locked")).to eq LedgerEntry.where(kind: "deposit", account: accounts).sum(:amount)

    # 2. Mỗi vị thế long có một vị thế short đối ứng
    expect(Position.sum(:size)).to eq 0

    # 3. Ký quỹ đang lock của ví futures đúng bằng phần lock của các lệnh futures còn chờ
    expect(Account.where(asset: usdt, wallet: "futures").sum(:locked))
      .to eq Order.where(wallet: "futures", status: %w[open untriggered]).sum(:locked_amount)

    # 4. Futures pool là đối ứng của các vị thế đang mở (chỉ lệch do làm tròn và funding)
    pool = User.futures_pool.account_for(usdt, "futures").reload.total
    funding = LedgerEntry.where(kind: "funding", account: User.futures_pool.accounts).sum(:amount)
    expect(pool - funding + Position.sum("size * entry_price")).to be_within(d("0.01")).of(0)

    # 5. Sổ lệnh và stop book trong RAM khớp với DB
    expect(Order.where(market: perp, status: "open").count).to eq engine(perp).book.size
    expect(Order.where(market: perp, status: "untriggered").count).to eq settlement(perp).stops.size
  end
end
```
```sh
bundle exec rspec
```
```
32 examples, 0 failures
```

#### Những gì sàn thật làm thêm

- **Ký quỹ duy trì theo bậc**: vị thế càng lớn, tỷ lệ ký quỹ duy trì càng cao, đòn bẩy tối đa càng thấp. Một vị thế 100 BTC không thể dùng 100x.
- **Index từ nhiều sàn**, mark price có làm mượt.
- **Thanh lý từng phần** cho vị thế lớn, và chuyển vị thế cho "liquidation engine" của sàn thay vì bán thẳng ra sổ lệnh.
- **ADL** khi quỹ bảo hiểm cạn.
- **Isolated margin, hedge mode**, TP/SL gắn vào vị thế (tự hủy khi vị thế đóng).
- **Futures có kỳ hạn** (quarterly), futures ký quỹ bằng coin (inverse, coin-margined).

Bài cuối của series: với tất cả những tính năng này, **sàn kiếm tiền bằng cách nào?**
