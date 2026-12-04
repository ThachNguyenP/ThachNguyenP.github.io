---
layout: post
title:  "279. Xây dựng sàn giao dịch (Margin: vay để giao dịch)."
date:   2026-12-04 15:09:00 +0700
author: thach
categories: [Coding]
tags: [Ruby, Rails, Investing]
image: assets/images/post_279/exchange-margin.png
series: build-exchange
---
Có 1 000 USDT nhưng muốn mua lượng BTC trị giá 3 000 USDT? Sàn cho các bro **vay** thêm 2 000 USDT, với điều kiện số tài sản trong tài khoản làm **tài sản đảm bảo**. Đó là giao dịch <mark>margin</mark> (ký quỹ). Bài này làm margin theo kiểu phổ biến nhất trên các sàn crypto: **cross margin, đòn bẩy tối đa 3x**.

#### Các khái niệm

- **Ví margin**: tách riêng khỏi ví spot. Tiền phải chuyển sang ví margin mới dùng làm tài sản đảm bảo được.
- **Vay** (<mark>borrow</mark>): sàn chuyển tiền từ quỹ cho vay (<mark>lending pool</mark>) vào ví margin, ghi nhận một khoản nợ.
- **Lãi** (<mark>interest</mark>): tính theo giờ trên số tiền vay.
- **Margin level**: tổng giá trị tài sản trong ví margin chia cho tổng nợ (gốc + lãi), cùng quy ra USDT.

```
margin level = tổng tài sản / tổng nợ
```

| Margin level | Ý nghĩa |
|---|---|
| Không nợ | ∞, an toàn tuyệt đối |
| ≥ 1.5 | Được vay thêm. Vay tối đa 3x nghĩa là: 1 000 vốn + 2 000 vay = 3 000 tài sản, nợ 2 000, level = 1.5 |
| 1.1 – 1.5 | Không được vay thêm, không được rút tiền ra nếu làm level < 1.5 |
| < 1.1 | **Bị thanh lý**: sàn tự bán tài sản để thu hồi nợ |

Tại sao thanh lý ở 1.1 mà không đợi tới 1.0? Vì bán tài sản cũng mất phí và bị trượt giá. Nếu đợi tới 1.0 mới bán thì số tiền thu về chắc chắn không đủ trả nợ, phần thiếu gọi là <mark>nợ xấu</mark> (bad debt).

**Long bằng margin**: vay USDT để mua BTC, kỳ vọng giá tăng.
**Short bằng margin**: vay BTC rồi bán lấy USDT, kỳ vọng giá giảm để mua lại BTC rẻ hơn mà trả nợ. Đây là cách duy nhất để kiếm tiền khi giá giảm trên thị trường spot.

#### Ví: spot, margin, futures

Từ bài này mỗi user có nhiều ví. Bảng <mark>accounts</mark> có thêm cột <mark>wallet</mark>, unique theo <mark>(user, asset, wallet)</mark>, cùng 2 cột cho khoản nợ: <mark>borrowed</mark> (gốc) và <mark>interest</mark> (lãi). Migration đã có ở bài 9.

```ruby
# app/models/account.rb

class Account < ApplicationRecord
  WALLETS = %w[spot margin futures].freeze

  belongs_to :user
  belongs_to :asset
  has_many :ledger_entries

  # Ví futures dùng cross margin: tiền mặt có thể âm tạm thời khi đang lỗ,
  # rủi ro được kiểm soát bằng thanh lý chứ không phải bằng check constraint.
  before_create { self.allow_negative = wallet == "futures" }

  def total = available + locked
  def debt = borrowed + interest

  def as_api = { asset: asset.code, wallet:, available:, locked:, borrowed:, interest: }
end
```
```ruby
# app/models/user.rb

def account_for(asset, wallet = "spot")
  accounts.find_or_create_by!(asset:, wallet:)
end
```

Nợ cũng đi qua sổ cái. <mark>Ledger</mark> ở bài 2 chỉ biết <mark>available</mark> và <mark>locked</mark>, giờ có thêm 2 loại số dư:

```ruby
# app/models/ledger.rb

BALANCES = %i[available locked borrowed interest].freeze

def commit!
  @changes.group_by(&:account).sort_by { |account, _| account.id }.each do |account, changes|
    delta = changes.group_by(&:balance).transform_values { |cs| cs.sum(&:amount) }
    Account.where(id: account.id).update_all(
      ["available = available + ?, locked = locked + ?, borrowed = borrowed + ?, interest = interest + ?, updated_at = ?",
       *BALANCES.map { delta.fetch(it, 0) }, Time.current]
    )
  # ...
end
```
Check constraint <mark>borrowed >= 0 AND interest >= 0</mark> đảm bảo không ai trả nợ quá số đang nợ.

#### Tài khoản hệ thống

Ở bài 5, sàn có một user <mark>fees@exchange.local</mark> nhận phí. Giờ có thêm 3 tài khoản nữa:

```ruby
# app/models/user.rb

class User < ApplicationRecord
  # Các tài khoản hệ thống của sàn
  SYSTEM = {
    fees: "fees@exchange.local",                  # nhận phí giao dịch
    lending_pool: "lending-pool@exchange.local",  # cho vay margin, nhận lãi
    insurance_fund: "insurance-fund@exchange.local", # quỹ bảo hiểm: nhận phí thanh lý, bù nợ xấu
    futures_pool: "futures-pool@exchange.local"   # đối ứng lãi/lỗ đã chốt và funding của futures
  }.freeze

  SYSTEM.each do |name, email|
    define_singleton_method(name) { find_or_create_by!(email:) { |u| u.system = true } }
  end
end
```
Tiền cho vay không tự sinh ra: lending pool phải có tiền trước. Sàn thật lấy từ vốn của sàn, hoặc từ chính người dùng gửi tiết kiệm (các sản phẩm "Earn"). Ở đây seed nạp sẵn:

```ruby
# db/seeds.rb

deposit(User.lending_pool, usdt, 10_000_000)
deposit(User.lending_pool, btc, 200)
deposit(User.insurance_fund, usdt, 1_000_000)
```

#### Định giá tài sản

Margin level cần quy mọi tài sản ra USDT. Giá lấy từ market spot tương ứng:

```ruby
# app/models/market.rb

# Giá spot của một tài sản tính bằng USDT, dùng để định giá tài sản margin
def self.usdt_price(asset)
  return BigDecimal(1) if asset.code == "USDT"

  find_by(kind: "spot", base_asset: asset, quote_asset: Asset.find_by!(code: "USDT"))&.last_price
end
```

```ruby
# app/services/margin_account.rb

# Ví margin (cross): vay thêm tiền để giao dịch, tài sản trong ví margin là tài sản đảm bảo.
#
#   margin level = tổng giá trị tài sản / tổng nợ (gốc + lãi), quy ra USDT
#   vay tối đa 3x  => margin level sau khi vay phải >= 1.5
#   margin level < 1.1 => bị thanh lý
class MarginAccount
  INITIAL_LEVEL = BigDecimal("1.5")
  LIQUIDATION_LEVEL = BigDecimal("1.1")

  def initialize(user)
    @user = user
  end

  def accounts = @user.accounts.where(wallet: "margin").includes(:asset).order(:asset_id)

  def summary
    rows = accounts.map { |a| [a, Market.usdt_price(a.asset)] }
    assets = rows.sum(BigDecimal(0)) { |a, price| price ? a.total * price : 0 }
    debt = rows.sum(BigDecimal(0)) { |a, price| price ? a.debt * price : 0 }
    { assets_value: assets, debt_value: debt, level: debt.positive? ? (assets / debt) : nil, accounts: rows }
  end

  # margin level nếu tài sản và nợ thay đổi thêm một lượng (tính bằng USDT)
  def level_after(assets_delta: 0, debt_delta: 0, s: summary)
    debt = s[:debt_value] + debt_delta
    debt.positive? ? (s[:assets_value] + assets_delta) / debt : nil
  end

  def liquidatable?(s = summary) = s[:level] && s[:level] < LIQUIDATION_LEVEL
end
```

"Cross" nghĩa là **mọi tài sản** trong ví margin cùng đảm bảo cho **mọi khoản nợ**. BTC lãi bù cho ETH lỗ. Ngược lại là <mark>isolated margin</mark>: mỗi cặp giao dịch có ví riêng, thanh lý cặp này không ảnh hưởng cặp khác.

#### Chuyển ví, vay, trả nợ

```ruby
# app/services/wallet_ops.rb

# Các thao tác ví: chuyển giữa các ví, vay và trả nợ margin.
# Mỗi method trả về nil nếu thành công, hoặc thông báo lỗi.
module WalletOps
  module_function

  def transfer(user, asset, amount, from:, to:)
    return "invalid wallet" unless [from, to].all? { Account::WALLETS.include?(it) } && from != to
    return "futures wallet only holds USDT" if (from == "futures" || to == "futures") && asset.code != "USDT"

    case from
    when "margin"
      return "margin account is being liquidated" if user.margin_liquidating?

      price = Market.usdt_price(asset) || 0
      level = MarginAccount.new(user).level_after(assets_delta: -amount * price)
      return "margin level would drop below #{MarginAccount::INITIAL_LEVEL}" if level && level < MarginAccount::INITIAL_LEVEL
    when "futures"
      free = FuturesAccount.new(user).summary[:free_margin]
      return "insufficient free margin (#{free.round(2).to_s('F')})" if amount > free
    end

    Ledger.post do |l|
      l.add(user.account_for(asset, from), :available, -amount, :transfer)
      l.add(user.account_for(asset, to), :available, amount, :transfer)
    end
    nil
  rescue Ledger::InsufficientFunds
    "insufficient #{asset.code} balance"
  end

  # Vay từ lending pool của sàn vào ví margin
  def borrow(user, asset, amount)
    return "margin account is being liquidated" if user.margin_liquidating?

    price = Market.usdt_price(asset) or return "#{asset.code} has no price yet"
    margin = MarginAccount.new(user)
    level = margin.level_after(assets_delta: amount * price, debt_delta: amount * price)
    return "margin level after borrowing would be #{level.round(4).to_s("F")}, need >= #{MarginAccount::INITIAL_LEVEL}" if level < MarginAccount::INITIAL_LEVEL

    account = user.account_for(asset, "margin")
    Ledger.post do |l|
      l.add(User.lending_pool.account_for(asset), :available, -amount, :borrow)
      l.add(account, :available, amount, :borrow)
      l.add(account, :borrowed, amount, :borrow)
    end
    nil
  rescue Ledger::InsufficientFunds
    "lending pool does not have enough #{asset.code}"
  end

  # Trả nợ: trả lãi trước, rồi tới gốc. Tiền về lending pool (phần lãi là thu nhập của sàn).
  def repay(user, asset, amount = nil)
    account = user.account_for(asset, "margin")
    amount = [amount || account.debt, account.debt, account.available].min
    return "nothing to repay" unless amount.positive?

    to_interest = [amount, account.interest].min
    Ledger.post do |l|
      l.add(account, :available, -amount, :repay)
      l.add(account, :interest, -to_interest, :repay)
      l.add(account, :borrowed, -(amount - to_interest), :repay)
      l.add(User.lending_pool.account_for(asset), :available, amount - to_interest, :repay)
      l.add(User.lending_pool.account_for(asset), :available, to_interest, :interest_income)
    end
    nil
  end
end
```

Vài điểm đáng chú ý:
- Lúc vay, cả tài sản lẫn nợ cùng tăng một lượng như nhau. Level 3 000 / 2 000 = 1.5 là giới hạn.
- Khi vay, tiền **di chuyển thật** từ lending pool sang ví người dùng (cột <mark>available</mark>), đồng thời ghi nợ ở cột <mark>borrowed</mark>. Tổng tiền trong hệ thống không đổi, bất biến "tổng số dư = tổng nạp - rút" ở bài 8 vẫn đúng.
- Trả nợ thì trả lãi trước, gốc sau, giống ngân hàng. Phần lãi ghi bằng kind riêng <mark>interest_income</mark>, để bài 12 thống kê được sàn thu bao nhiêu tiền lãi.
- Rút tiền khỏi ví margin cũng phải kiểm tra level, không thì vay xong chuyển hết về ví spot là "ôm tiền chạy".

```ruby
# config/routes.rb

resources :transfers, only: :create
resources :loans, only: :create do
  post :repay, on: :collection
end
```
Controller chỉ gọi <mark>WalletOps</mark> rồi trả lỗi nếu có, không có gì đặc biệt.

#### Đặt lệnh bằng ví margin

Lệnh có thêm cột <mark>wallet</mark>. Lệnh margin lock tiền ở ví margin, và khi khớp thì tiền vào ví margin:

```ruby
# app/services/settlement.rb

def settle_spot(fill, maker, taker)
  # ...
  # Người mua: trả USDT đang lock, nhận BTC (trừ phí). Ví spot hoặc margin tùy lệnh.
  @ledger.add(account(buyer.user_id, @quote, buyer.wallet), :locked, -quote_quantity, :trade, trade)
  @ledger.add(account(buyer.user_id, @base, buyer.wallet), :available, quantity - buyer_fee, :trade, trade)
  # Người bán: trả BTC đang lock, nhận USDT (trừ phí)
  @ledger.add(account(seller.user_id, @base, seller.wallet), :locked, -quantity, :trade, trade)
  @ledger.add(account(seller.user_id, @quote, seller.wallet), :available, quote_quantity - seller_fee, :trade, trade)
  # ...
end

def account(user_id, asset, wallet = "spot")
  @accounts[[user_id, asset.id, wallet]] ||= Account.find_or_create_by!(user_id:, asset:, wallet:)
end
```
Một lệnh margin bán và một lệnh spot mua khớp với nhau bình thường, sổ lệnh không phân biệt ví.

```sh
./api.sh POST /transfers '{"asset":"USDT","amount":"1000","from":"spot","to":"margin"}'
./api.sh POST /loans '{"asset":"USDT","amount":"2000"}'
./api.sh POST /orders '{"market":"BTC_USDT","side":"buy","type":"market","quote_amount":"3000","wallet":"margin"}'
```

#### Risk engine

Lãi phải được cộng dồn theo thời gian, và phải có ai đó liên tục canh margin level để thanh lý. Việc này không thuộc về matching worker (worker chỉ làm việc khi có lệnh), mà là một process riêng: <mark>risk engine</mark>, mỗi giây chạy một vòng.

```ruby
# app/services/risk_engine.rb

class RiskEngine
  HOURLY_INTEREST_RATE = BigDecimal(ENV.fetch("HOURLY_INTEREST_RATE", "0.0005")) # 0.05%/giờ
  INTEREST_EVERY = 60 # giây

  def initialize
    @usdt = Asset.find_by!(code: "USDT")
    @interest_at = Time.current
  end

  def run
    $stdout.sync = true
    stopping = false
    %w[INT TERM].each { |sig| Signal.trap(sig) { stopping = true } }
    until stopping
      tick
      sleep 1
    end
  end

  def tick
    accrue_interest if Time.current - @interest_at >= INTEREST_EVERY
    Market.where(kind: "perpetual").find_each { fund(it) if funding_due?(it) } # bài 11
    margin_users.each { check_margin(it) }
    futures_users.each { check_futures(it) }                                   # bài 11
    cover_futures_bad_debt                                                     # bài 11
  end

  def accrue_interest
    elapsed = Time.current - @interest_at
    @interest_at = Time.current
    Account.where(wallet: "margin").where("borrowed > 0").includes(:asset).find_each do |account|
      amount = (account.borrowed * HOURLY_INTEREST_RATE * elapsed / 3600).round(account.asset.precision, :up)
      Ledger.post { it.add(account, :interest, amount, :interest) }
    end
  end
end
```
```ruby
# lib/tasks/risk.rake

namespace :risk do
  desc "Run the risk engine: margin interest, futures funding, liquidations"
  task run: :environment do
    RiskEngine.new.run
  end
end
```

Lãi 0.05% mỗi giờ nghe thì nhỏ, nhưng nhân 24 × 365 là 438% một năm. Con số này cố tình để cao cho dễ thấy khi demo, sàn thật thấp hơn nhiều. Sàn thật tính lãi theo từng tài sản, thay đổi theo cung cầu: USDT bị vay nhiều thì lãi tăng.

Lãi chỉ tăng cột <mark>interest</mark> (nợ), không trừ vào tiền của ai, nên tổng số dư toàn hệ thống vẫn không đổi. Tiền lãi chỉ thực sự chảy về sàn khi người dùng trả nợ.

#### Thanh lý: một chuỗi nhiều bước

Thanh lý margin phức tạp hơn tưởng tượng, vì phải bán tài sản **qua sổ lệnh**, mà lệnh thì phải chờ matching worker khớp. Risk engine không thể làm tất cả trong một transaction. Nên chia thành các bước, mỗi vòng làm một bước rồi chờ kết quả:

```
level < 1.1
  └─> 1. Đánh dấu margin_liquidating, hủy mọi lệnh margin đang chờ (người dùng không đặt lệnh margin được nữa)
  └─> 2. Dùng tiền sẵn có trả nợ
  └─> 3. Còn nợ coin (đang short): dùng USDT mua lại coin
      Còn nợ USDT (đang long): bán coin lấy USDT
  └─> 4. Không còn gì để bán mà vẫn nợ: quỹ bảo hiểm trả thay (nợ xấu)
  └─> hết nợ: bỏ đánh dấu
```

```ruby
# app/services/risk_engine.rb

def margin_users
  User.where(margin_liquidating: true).or(User.where(id: Account.where(wallet: "margin").where("borrowed > 0").select(:user_id)))
end

def check_margin(user)
  margin = MarginAccount.new(user)
  unless user.margin_liquidating?
    return unless margin.liquidatable?

    log "margin liquidation started for #{user.email}, level #{margin.summary[:level].round(4)}"
    user.update!(margin_liquidating: true)
    user.orders.where(wallet: "margin", status: %w[pending untriggered open]).each { CancelOrder.call(it) }
    return
  end
  return if user.orders.where(wallet: "margin", status: %w[pending untriggered open]).exists?

  accounts = margin.accounts.to_a
  accounts.each { |a| WalletOps.repay(user, a.asset) if a.debt.positive? && a.available.positive? }
  accounts = margin.accounts.to_a
  debts = accounts.select { it.debt.positive? }
  return finish_margin_liquidation(user) if debts.empty?

  usdt = accounts.find { it.asset == @usdt }
  # Đang nợ coin (bán khống): dùng USDT mua lại coin để trả
  debts.reject { it.asset == @usdt }.each do |debt|
    market = spot_market(debt.asset) or next
    price = market.last_price or next
    budget = [usdt&.available.to_d, debt.debt * price * BigDecimal("1.05")].min
    next if budget < market.min_notional

    return liquidation_order(user, market, side: "buy", ord_type: "market", quote_amount: @usdt.floor(budget))
  end
  # Đang nợ USDT (mua bằng tiền vay): bán các coin đang có để lấy USDT
  accounts.reject { it.asset == @usdt || it.debt.positive? || it.available.zero? }.each do |holding|
    market = spot_market(holding.asset) or next
    quantity = (holding.available / market.lot_size).floor * market.lot_size
    next if quantity.zero? || (market.last_price || 0) * quantity < market.min_notional

    return liquidation_order(user, market, side: "sell", ord_type: "market", quantity:)
  end

  # Không còn gì để bán: phần nợ còn lại là nợ xấu, quỹ bảo hiểm trả thay cho lending pool
  Ledger.post do |l|
    debts.each do |debt|
      l.add(User.insurance_fund.account_for(debt.asset), :available, -debt.debt, :bad_debt)
      l.add(User.lending_pool.account_for(debt.asset), :available, debt.debt, :bad_debt)
      l.add(debt, :interest, -debt.interest, :bad_debt)
      l.add(debt, :borrowed, -debt.borrowed, :bad_debt)
    end
  end
  log "margin bad debt for #{user.email} covered by insurance fund"
  finish_margin_liquidation(user)
end

private

def liquidation_order(user, market, **params)
  order = PlaceOrder.call(user:, market:, params: params.merge(wallet: market.perpetual? ? "futures" : "margin", liquidation: true))
  log "liquidation order failed for #{user.email}: #{order.errors.full_messages.join(", ")}" unless order.persisted?
  order
end
```

Lệnh thanh lý là lệnh market bình thường, có thêm cờ <mark>liquidation</mark>. Trong lúc thanh lý, <mark>PlaceOrder</mark> chặn mọi lệnh margin của người dùng, chỉ cho lệnh thanh lý đi qua:

```ruby
# app/services/place_order.rb

if order.wallet == "margin" && @user.margin_liquidating? && !order.liquidation
  return reject(order, "margin account is being liquidated")
end
```

Người bị thanh lý còn phải trả thêm **phí thanh lý** 0.5%, tiền vào quỹ bảo hiểm. Lệnh thanh lý luôn là lệnh market nên luôn là taker:

```ruby
# app/services/settlement.rb

LIQUIDATION_FEE_RATE = BigDecimal("0.005") # phí thanh lý (margin và futures), vào quỹ bảo hiểm

def settle_spot(fill, maker, taker)
  # ...
  # Lệnh thanh lý margin (luôn là taker): trả thêm phí thanh lý vào quỹ bảo hiểm, tính trên tài sản vừa nhận
  if taker.liquidation
    asset, amount = taker.sell? ? [@quote, quote_quantity] : [@base, quantity]
    transfer(account(taker.user_id, asset, taker.wallet), account(@insurance.id, asset),
             asset.floor(amount * LIQUIDATION_FEE_RATE), :liquidation_fee, trade)
  end
end
```

#### Ví dụ bằng số

Phí taker 0.2%, phí thanh lý 0.5%.

| Bước | Tài sản | Nợ | Margin level |
|---|---|---|---|
| Chuyển 1 000 USDT vào ví margin | 1 000 USDT | 0 | ∞ |
| Vay 2 000 USDT | 3 000 USDT | 2 000 | 1.5 |
| Mua BTC bằng 3 000 USDT ở giá 60 000, nhận 0.05 - 0.2% phí = 0.0499 BTC | 0.0499 BTC = 2 994 | 2 000 | 1.497 |
| BTC xuống 50 000 | 2 495 | 2 000 | 1.2475 |
| BTC xuống 45 000 | 2 245.5 | 2 000 | 1.1228 |
| BTC xuống 40 000 | 1 996 | 2 000 | **0.998**, thanh lý |

Giá rơi thẳng từ 45 000 xuống 40 000 nên lúc risk engine kịp nhìn thấy thì level đã dưới 1. Bán 0.0499 BTC ở 40 000:

```
  1 996.000  USDT bán được
-     3.992  phí taker 0.2%
-     9.980  phí thanh lý 0.5%
= 1 982.028  USDT, trả nợ 2 000 => còn thiếu 17.972
```
17.972 USDT là nợ xấu, quỹ bảo hiểm trả thay cho lending pool. Người dùng mất toàn bộ 1 000 USDT vốn ban đầu, nhưng **không nợ sàn thêm đồng nào**. Lending pool lấy lại đủ 2 000.

Đây là chức năng chính của quỹ bảo hiểm: hấp thụ những cú giá chạy nhanh hơn tốc độ thanh lý. Quỹ được nuôi bằng phí thanh lý của những lần thanh lý "suôn sẻ", lúc còn dư tiền sau khi trả nợ.

#### Test

```ruby
# spec/services/margin_spec.rb

RSpec.describe "margin trading" do
  let(:trader) { user_with(margin_usdt: 1_000) }
  let(:market_maker) { user_with(btc: 10, usdt: 1_000_000) }

  before do
    fund(User.lending_pool, usdt: 1_000_000, btc: 10)
    fund(User.insurance_fund, usdt: 100_000)
    trade_at(60_000)
  end

  def margin = MarginAccount.new(trader).summary

  it "lets the user borrow up to 3x (margin level >= 1.5)" do
    expect(WalletOps.borrow(trader, usdt, d(2_000))).to be_nil # tài sản 3000 / nợ 2000 = 1.5
    expect(margin[:level]).to eq d("1.5")
    expect(WalletOps.borrow(trader, usdt, d(1))).to match(/margin level after borrowing/)
  end

  it "charges interest over time, and repay pays interest first" do
    WalletOps.borrow(trader, usdt, d(2_000))
    freeze_time do
      risk = RiskEngine.new
      travel 1.hour
      risk.accrue_interest
    end
    account = trader.account_for(usdt, "margin").reload
    expect(account.interest).to eq d(1) # 2000 * 0.05% * 1 giờ

    WalletOps.repay(trader, usdt, d(500))
    account.reload
    expect([account.interest, account.borrowed]).to eq [0, d("1501")]
  end

  it "liquidates step by step when the margin level falls below 1.1, insurance covers the bad debt" do
    place(market_maker, side: "sell", price: 60_000, quantity: "0.05")
    WalletOps.borrow(trader, usdt, d(2_000))
    place(trader, side: "buy", type: "market", quote_amount: 3_000, wallet: "margin")
    run_engine
    expect(balance(trader, btc, "margin")).to eq [d("0.0499"), 0]

    place(market_maker, side: "buy", price: 40_000, quantity: "1") # người mua chờ ở 40 000
    trade_at(40_000)
    risk = RiskEngine.new

    risk.tick # bước 1: đánh dấu đang thanh lý
    expect(trader.reload.margin_liquidating).to be true

    risk.tick # bước 2: bán BTC bằng lệnh market
    liquidation = trader.orders.find_by!(liquidation: true)
    run_engine
    expect(liquidation.reload.status).to eq "filled"

    insurance_before = balance(User.insurance_fund, usdt).first
    risk.tick # bước 3: trả nợ bằng USDT vừa bán được, phần thiếu do quỹ bảo hiểm bù
    expect(trader.account_for(usdt, "margin").reload.debt).to eq 0
    expect(trader.reload.margin_liquidating).to be false
    expect(balance(User.lending_pool, usdt).first).to eq d(1_000_000) # lending pool nhận đủ tiền gốc
    expect(balance(User.insurance_fund, usdt).first).to be < insurance_before
  end
end
```

Test thời gian dùng <mark>freeze_time</mark> và <mark>travel</mark> của <mark>ActiveSupport::Testing::TimeHelpers</mark> (thêm vào <mark>RSpec.configure</mark>). Lúc đầu tôi chỉ dùng <mark>travel 1.hour</mark> và test fail với 0.999867 thay vì 1: <mark>travel</mark> làm tròn mất phần micro giây, nên khoảng thời gian bị hụt đi một chút. Đóng băng thời gian trước khi tạo <mark>RiskEngine</mark> thì khoảng cách đúng bằng 1 giờ.

#### Những gì sàn thật làm thêm

- **Lãi suất thả nổi** theo cung cầu từng tài sản, có khi lên rất cao với coin bị short nhiều.
- **Margin call**: gửi email, thông báo khi level xuống tới khoảng 1.3, trước khi thanh lý.
- **Thanh lý từng phần**: chỉ bán đủ để level quay về mức an toàn, thay vì bán sạch.
- **Isolated margin**: mỗi cặp giao dịch một ví riêng, rủi ro không lan sang nhau.
- **Giới hạn vay** theo từng tài sản và theo tổng tiền sàn có thể cho vay.

Bài tiếp theo là phần mà các sàn crypto kiếm nhiều tiền nhất: **futures vĩnh cửu**.
