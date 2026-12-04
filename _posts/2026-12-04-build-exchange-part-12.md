---
layout: post
title:  "281. Xây dựng sàn giao dịch (Sàn kiếm tiền bằng cách nào)."
date:   2026-12-04 15:11:00 +0700
author: thach
categories: [Coding]
tags: [Economics, Investing]
image: assets/images/post_281/exchange-revenue.png
series: build-exchange
---
Sau 11 bài, chúng ta đã có một sàn với spot, lệnh stop, margin và futures. Bài cuối nhìn lại toàn bộ hệ thống từ góc độ kinh doanh: **tiền của sàn đến từ đâu**. Một phần câu trả lời đã nằm sẵn trong code (các tài khoản hệ thống), phần còn lại là những nguồn thu mà sàn thật có nhưng series không làm.

#### Đếm tiền: API /stats

Mọi khoản thu của sàn đều đi qua sổ cái, vào các tài khoản hệ thống. Thống kê chỉ là vài câu <mark>SUM</mark>:

```ruby
# app/controllers/stats_controller.rb

# Sàn kiếm được bao nhiêu, từ đâu
class StatsController < ApplicationController
  def show
    render json: {
      trading_fees: balances(User.fees),
      interest_income: income("interest_income", User.lending_pool),
      liquidation_fees: income("liquidation_fee", User.insurance_fund),
      insurance_fund: balances(User.insurance_fund),
      lending_pool: balances(User.lending_pool),
      loans_outstanding: Account.where(wallet: "margin").joins(:asset).group("assets.code").sum("borrowed + interest"),
      futures_pool: balances(User.futures_pool),
      volume_24h: Trade.where(created_at: 24.hours.ago..).joins(:market).group("markets.symbol").sum(:quote_quantity),
      open_interest: Position.open.where("size > 0").joins(:market).group("markets.symbol").sum(:size)
    }
  end

  private

  def balances(user)
    user.accounts.includes(:asset).each_with_object(Hash.new(0)) { |a, h| h[a.asset.code] += a.total }
  end

  # Chỉ tính phần tiền chảy vào tài khoản của sàn (bút toán bên kia là tiền trừ của người dùng)
  def income(kind, receiver)
    LedgerEntry.where(kind:, account: receiver.accounts).joins(account: :asset).group("assets.code").sum(:amount)
  end
end
```

Lần đầu viết, tôi tính phí thanh lý bằng <mark>LedgerEntry.where(kind: "liquidation_fee").sum(:amount)</mark> và nhận được 0. Đúng thôi: mỗi khoản phí là 2 bút toán, -X ở tài khoản người dùng và +X ở quỹ bảo hiểm, cộng lại luôn bằng 0. Phải lọc theo **tài khoản nhận**. Sổ cái kép (double-entry) luôn cân bằng, đó là ưu điểm của nó, nhưng cũng là cái bẫy khi viết thống kê.

Kết quả sau khoảng 10 phút cho bot giao dịch trên 4 market (có một cú đạp giá SOL 18% và vài vụ thanh lý):

```json
{
  "trading_fees": { "USDT": "34686.146133", "BTC": "0.0950804", "ETH": "0.576602", "SOL": "89.36992" },
  "interest_income": { "USDT": "0.137834" },
  "liquidation_fees": { "USDT": "146.921009" },
  "insurance_fund": { "USDT": "1000146.921009", "BTC": "10.0", "ETH": "100.0", "SOL": "5000.0" },
  "lending_pool": { "USDT": "10000000.137834", "BTC": "200.0", "ETH": "2000.0", "SOL": "50000.0" },
  "loans_outstanding": { "USDT": "0.0", "SOL": "0.0" },
  "futures_pool": { "USDT": "7242.726978" },
  "volume_24h": {
    "BTC_USDT": "4325405.289032", "ETH_USDT": "1138173.33158",
    "SOL_USDT": "10863882.7242", "BTCUSDT_PERP": "6067931.9406"
  },
  "open_interest": { "BTCUSDT_PERP": "17.894" }
}
```

Quy hết ra USDT: phí giao dịch khoảng **51 800 USDT** trên khối lượng **22.4 triệu USDT**, tức sàn giữ lại khoảng 0.23% mỗi đồng được giao dịch. Lãi cho vay và phí thanh lý nhỏ không đáng kể. Đây cũng là cơ cấu thu nhập của các sàn thật: **phí giao dịch là nguồn thu lớn nhất**, bỏ xa phần còn lại.

#### 1. Phí giao dịch

Mỗi lần khớp, sàn thu phí từ **cả hai bên**:

| | Maker (lệnh nằm chờ trên sổ) | Taker (lệnh khớp ngay) |
|---|---|---|
| Spot trong series | 0.1% | 0.2% |
| Futures trong series | 0.02% | 0.05% |

Một giao dịch spot 10 000 USDT mang về cho sàn 10 + 20 = 30 USDT. Sàn không cần biết giá lên hay xuống, chỉ cần **người ta giao dịch nhiều**.

**Tại sao maker rẻ hơn taker?** Maker là người cung cấp thanh khoản: lệnh của họ nằm sẵn trên sổ để người khác khớp vào. Sổ lệnh càng dày, spread càng hẹp, càng hấp dẫn taker, mà taker thì trả phí cao. Nhiều sàn còn cho market maker lớn **phí âm** (rebate): khớp lệnh maker thì được sàn trả tiền.

**Tại sao futures phí thấp mà vẫn là mỏ vàng?** Phí futures tính trên **giá trị vị thế**, không phải trên ký quỹ. 500 USDT ký quỹ với đòn bẩy 20x mở vị thế 10 000 USDT. Mở rồi đóng bằng lệnh market tốn 2 × 10 000 × 0.05% = **10 USDT, tức 2% số vốn** mỗi lần vào ra. Người dùng giao dịch 10 lần một ngày thì mất 20% vốn chỉ vì phí. Đòn bẩy nhân khối lượng giao dịch, và nhân luôn doanh thu của sàn. Đó là lý do các sàn quảng cáo đòn bẩy 100x, 125x.

Các sàn còn có:
- **Bậc phí VIP** theo khối lượng 30 ngày: giao dịch càng nhiều phí càng rẻ, giữ chân cá voi và market maker.
- **Giảm phí khi trả bằng token của sàn**: tạo nhu cầu cho token đó, mà sàn thường nắm giữ một lượng lớn.
- **Phí mua coin nhanh** (convert, mua bằng thẻ): giá hiển thị đã cộng thêm phần chênh lệch, cao hơn hẳn phí trên sổ lệnh.

#### 2. Lãi cho vay margin

Ở bài 10, tiền cho vay lấy từ <mark>lending pool</mark>, lãi người dùng trả được ghi là <mark>interest_income</mark>. Trên sàn thật, lending pool thường là tiền của **chính người dùng khác**, gửi vào sản phẩm "Earn" / "Savings" với lãi suất thấp. Sàn cho người dùng margin vay lại với lãi suất cao hơn, ăn **chênh lệch lãi suất**, giống hệt ngân hàng.

Người vay margin còn thường là người chịu rủi ro cao, bị thanh lý nhiều, nên sàn thu thêm cả phí thanh lý.

#### 3. Phí thanh lý và quỹ bảo hiểm

Mỗi vụ thanh lý trả 0.5% giá trị vào quỹ bảo hiểm (bài 10, 11). Khi thị trường bình thường, thanh lý diễn ra suôn sẻ, quỹ tăng dần. Khi giá sập quá nhanh, quỹ bù nợ xấu. Trong ví dụ ở trên, quỹ bảo hiểm thu 146.92 USDT phí từ một vụ thanh lý futures.

Về lý thuyết quỹ bảo hiểm là để bảo vệ hệ thống, không phải doanh thu. Nhưng quỹ của các sàn lớn đã tích lũy lên tới hàng trăm triệu, có khi hàng tỷ USD, và việc dùng phần dư thế nào là do sàn quyết định.

#### 4. Funding: sàn không lấy

Một hiểu lầm phổ biến: funding rate là phí của sàn. **Không phải.** Funding chuyển từ long sang short (hoặc ngược lại), tổng bằng 0. Trong code ở bài 11, funding đi qua <mark>futures_pool</mark> nhưng pool không giữ lại đồng nào. Sàn chỉ hưởng lợi gián tiếp: funding giữ giá futures bám theo spot, người dùng tin tưởng sản phẩm hơn và giao dịch nhiều hơn.

Tương tự, **sàn không thắng hay thua trong các vị thế futures**. Bất biến <mark>futures pool + Σ size × entry = 0</mark> ở bài 11 cho thấy: tiền người thua trả cho người thắng, sàn chỉ thu phí ở giữa. Mô hình này gọi là **sàn khớp lệnh** (order book exchange). Khác hẳn mô hình "B-book" của một số sàn forex / CFD, nơi sàn **là đối thủ** của khách hàng: khách lỗ thì sàn lời. Mô hình đó tạo ra động cơ để sàn mong khách thua, nên các bro cần biết mình đang giao dịch trên loại sàn nào.

#### 5. Phí rút tiền

Nạp tiền thường miễn phí, rút tiền thì mất phí cố định, ví dụ 1 USDT cho một lần rút qua mạng TRON. Phí này thường **cao hơn phí mạng thật** mà sàn phải trả, nhất là khi sàn gom nhiều lệnh rút vào một giao dịch blockchain. Phần chênh lệch là doanh thu.

API <mark>/withdrawals</mark> ở bài 2 chưa thu phí. Đây là một bài tập nhỏ: thêm cột <mark>withdrawal_fee</mark> cho bảng <mark>assets</mark>, rồi khi rút thì chuyển phần phí sang tài khoản <mark>fees</mark> trong cùng một <mark>Ledger.post</mark>.

#### 6. Niêm yết (listing) và launchpad

Một dự án muốn token của mình được giao dịch trên sàn lớn phải trả **phí niêm yết**, có khi bằng tiền, có khi bằng một phần token. Sàn còn tổ chức **launchpad**: bán token mới cho người dùng, thu phí từ dự án, và người dùng phải giữ token của sàn mới được tham gia. Một market mới chỉ là một dòng trong bảng <mark>markets</mark>, nhưng có thể đáng giá hàng triệu USD.

Thêm market mới cũng làm tăng khối lượng giao dịch, quay về nguồn thu số 1.

#### 7. Market making

Bot trong series có một **market maker**: tài khoản luôn treo 5 mức giá mua, 5 mức giá bán quanh giá hiện tại. Nó kiếm tiền từ **spread**: mua ở giá thấp hơn một chút, bán ở giá cao hơn một chút, lặp lại hàng nghìn lần. Không có nó, sổ lệnh mỏng tới mức một lệnh bán lớn là ăn sạch bên mua (bài 9 đã thấy hậu quả: stop-loss kích hoạt mà không khớp được).

Sàn thật thì:
- Ký hợp đồng với các công ty market making chuyên nghiệp: giảm phí hoặc trả rebate, đổi lại họ cam kết luôn giữ spread hẹp và khối lượng đủ lớn.
- Một số sàn có **bộ phận market making riêng**, giao dịch trên chính sàn của mình. Đây là vùng xung đột lợi ích lớn nhất: bộ phận đó nhìn thấy mọi lệnh, kể cả lệnh stop đang ẩn và vị thế sắp bị thanh lý của khách hàng.

#### 8. Tiền của khách hàng (float)

Tiền khách gửi vào sàn nằm trong ví và tài khoản ngân hàng của sàn. Hàng tỷ USD tiền mặt gửi ngân hàng hay mua trái phiếu chính phủ đều sinh lãi, và lãi đó thuộc về sàn. Coin của khách có thể được đem đi **staking** để nhận thưởng, sàn trả lại cho khách một phần và giữ phần còn lại làm hoa hồng.

Đây cũng là nơi nguy hiểm nhất. FTX sụp đổ năm 2022 vì tiền của khách được chuyển sang cho công ty liên quan dùng để đầu tư. Khi khách đồng loạt rút, sàn không còn tiền để trả. Trong series, bất biến đầu tiên ở bài 8, **tổng số dư = tổng nạp - rút**, chỉ kiểm tra được con số trong database. Sàn thật cần thêm **chứng minh dự trữ** (proof of reserves): chứng minh công khai rằng số coin sàn đang giữ trên blockchain lớn hơn hoặc bằng tổng số dư của khách hàng.

#### 9. Những nguồn khác

- **Token của sàn**: phát hành token, dùng để giảm phí, tham gia launchpad, rồi định kỳ mua lại và đốt một phần lợi nhuận để đẩy giá.
- **OTC desk**: khớp các giao dịch rất lớn ngoài sổ lệnh, thu phí hoặc ăn chênh lệch giá.
- **P2P**: sàn làm trung gian mua bán giữa người dùng bằng tiền pháp định.
- **Thẻ thanh toán crypto, copy trading, bot giao dịch**: mỗi sản phẩm đều thu phí.
- **Dữ liệu**: bán dữ liệu thị trường, gói API tốc độ cao, đặt máy chủ gần matching engine (colocation) cho các quỹ giao dịch tần suất cao.

#### Tóm lại

| Nguồn thu | Trong series | Tỷ trọng ở sàn thật |
|---|---|---|
| Phí giao dịch spot, futures | Có (tài khoản <mark>fees</mark>) | Lớn nhất |
| Lãi cho vay margin | Có (<mark>lending_pool</mark>, <mark>interest_income</mark>) | Trung bình |
| Phí thanh lý | Có (<mark>insurance_fund</mark>) | Nhỏ, nhưng quỹ rất lớn |
| Funding | Không phải doanh thu | 0 |
| Phí rút tiền | Bài tập | Nhỏ |
| Listing, launchpad, token của sàn | Không | Lớn ở một số sàn |
| Market making, OTC | Bot demo | Tùy sàn |
| Lãi trên tiền khách gửi, staking | Không | Lớn khi lãi suất cao |

Điểm chung của tất cả: sàn kiếm tiền từ **hoạt động** của người dùng, không phải từ việc người dùng thắng hay thua. Giá lên sàn có lời, giá xuống sàn cũng có lời, thị trường càng biến động thì người ta càng giao dịch nhiều, sàn càng lời. Còn người dùng, sau khi trừ phí, funding và những lần bị thanh lý, thì phần lớn là thua. Đây có lẽ là bài học đáng giá nhất của cả series.

#### Tổng kết series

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
| 9 | Lệnh stop: stop-loss, take-profit, StopBook, kích hoạt dây chuyền |
| 10 | Margin: ví margin, vay và trả nợ, lãi, risk engine, thanh lý nhiều bước, quỹ bảo hiểm |
| 11 | Futures vĩnh cửu: vị thế, đòn bẩy, mark price, PnL, funding, thanh lý, giá thanh lý |
| 12 | Sàn kiếm tiền bằng cách nào |

Cấu trúc thư mục cuối cùng:
```
app
  |––channels
       |––application_cable/connection.rb, market_channel.rb, user_channel.rb
  |––controllers
       |––users, me, balances, deposits, withdrawals, transfers, loans
       |––orders, positions, markets, stats, demo
  |––lib/matching
       |––book_order.rb, price_level.rb, order_book.rb, engine.rb, stop_book.rb
  |––models
       |––user, asset, account, ledger_entry, ledger, market, order, trade, position, engine_command
  |––services
       |––place_order.rb, cancel_order.rb, settlement.rb, matching_worker.rb, broadcaster.rb
       |––wallet_ops.rb, margin_account.rb, futures_account.rb, risk_engine.rb
lib/tasks
  |––matching.rake, risk.rake, exchange.rake
script
  |––bot.rb, whale.rb, bench_engine.rb, bench_settlement.rb
public
  |––index.html, app.js, style.css
spec
  |––matching/engine_spec.rb
  |––services/settlement_spec.rb, invariants_spec.rb, stop_orders_spec.rb, margin_spec.rb, futures_spec.rb
compose.yml, Procfile.dev, bin/dev
```

Toàn bộ sàn có 4 loại process, chạy bằng một lệnh:

```
# Procfile.dev
web: LOG_LEVEL=warn bin/rails server -p 3333
engine: bin/rails matching:run_all
risk: bin/rails risk:run
bot: ruby script/bot.rb
```
```sh
bin/rails db:setup   # tạo DB, migrate, seed: 3 market spot, 1 market futures, tài khoản demo alice và bob
bin/dev
```

<mark>bin/dev</mark> là một script Ruby nhỏ đọc <mark>Procfile.dev</mark>, chạy từng process, gắn tên vào trước mỗi dòng log, Ctrl+C thì dừng tất cả (giống <mark>foreman</mark>, nhưng không cần cài thêm gem). Web chạy ở cổng 3333 thay vì 3000, nên gọi API bằng <mark>API_URL=http://localhost:3333 ./api.sh GET /me</mark>.

Để xem sàn hoạt động trực quan, tôi viết thêm một giao diện web nhỏ trong thư mục <mark>public/</mark>, chỉ dùng HTML và JavaScript thuần, không cần build: biểu đồ nến, sổ lệnh, form đặt lệnh (limit, market, stop), vị thế futures kèm giá thanh lý vẽ thẳng lên biểu đồ, panel margin, và bảng doanh thu của sàn lấy từ <mark>/stats</mark>. Mở <mark>http://localhost:3333</mark>, chọn tài khoản alice hoặc bob, rồi chạy <mark>ruby script/whale.rb BTC_USDT -5</mark> để "cá voi" đạp giá xuống 5% và xem stop-loss kích hoạt, vị thế bị thanh lý theo thời gian thực. Giao diện chỉ gọi các API và WebSocket đã viết trong series, nên tôi không giải thích code của nó ở đây.

Cảm ơn các bro đã theo dõi tới cuối series. Nhắc lại lần nữa: code trong series chỉ để học. Những thứ còn thiếu để thành một sàn thật (pháp lý, KYC, bảo mật, ví blockchain, vận hành) đã được liệt kê ở bài 8, và chúng khó hơn phần code rất nhiều.
