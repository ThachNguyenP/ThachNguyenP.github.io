---
layout: post
title:  "275. Xây dựng sàn giao dịch (Dữ liệu thị trường)."
date:   2026-12-04 15:05:00 +0700
author: thach
categories: [Coding]
tags: [Ruby, Rails, Postgres]
image: assets/images/post_275/exchange-market-data.png
series: build-exchange
---
Người dùng cần nhìn thấy thị trường trước khi đặt lệnh: giá đang là bao nhiêu, bên mua bên bán đang xếp hàng ra sao, vừa khớp những gì, nến biểu đồ thế nào. Bài này làm 5 API công khai, không cần đăng nhập:

| API | Nội dung |
|---|---|
| <mark>GET /markets</mark> | Danh sách market và quy tắc giao dịch |
| <mark>GET /markets/:symbol/depth</mark> | Sổ lệnh gộp theo mức giá |
| <mark>GET /markets/:symbol/trades</mark> | Các lần khớp gần nhất |
| <mark>GET /markets/:symbol/ticker</mark> | Thống kê 24 giờ |
| <mark>GET /markets/:symbol/candles</mark> | Nến OHLCV cho biểu đồ |

```ruby
# config/routes.rb

resources :markets, only: :index, param: :symbol do
  member do
    get :depth
    get :trades
    get :ticker
    get :candles
  end
end
```
<mark>param: :symbol</mark> để URL dùng <mark>/markets/BTC_USDT/depth</mark> thay vì id.

#### Controller

```ruby
# app/controllers/markets_controller.rb

class MarketsController < ApplicationController
  INTERVALS = { "1m" => 1.minute, "5m" => 5.minutes, "15m" => 15.minutes, "1h" => 1.hour, "1d" => 1.day }.freeze

  before_action :set_market, except: :index

  def index
    render json: Market.includes(:base_asset, :quote_asset).map(&:as_api)
  end

  # Sổ lệnh gộp theo mức giá
  def depth
    open_orders = @market.orders.where(status: "open")
    remaining = Arel.sql("SUM(quantity - filled_quantity)")

    render json: {
      bids: open_orders.where(side: "buy").group(:price).order(price: :desc).limit(limit).pluck(:price, remaining),
      asks: open_orders.where(side: "sell").group(:price).order(price: :asc).limit(limit).pluck(:price, remaining)
    }
  end

  def trades
    render json: @market.trades.order(id: :desc).limit(limit).map(&:as_api)
  end

  # Thống kê 24 giờ gần nhất
  def ticker
    day = @market.trades.where(created_at: 24.hours.ago..)
    high, low, volume, quote_volume, count = day.pick(
      Arel.sql("MAX(price), MIN(price), COALESCE(SUM(quantity), 0), COALESCE(SUM(quote_quantity), 0), COUNT(*)")
    )
    open = day.order(:id).pick(:price)
    last = @market.trades.order(:id).last&.price

    render json: {
      symbol: @market.symbol, last:, open:, high:, low:, volume:, quote_volume:, count:,
      change_percent: open && last ? ((last - open) / open * 100).round(2) : nil
    }
  end

  # Nến OHLCV, gom trade theo từng khoảng thời gian bằng date_bin của PostgreSQL
  def candles
    interval = INTERVALS.fetch(params.fetch(:interval, "1m")) { return render json: { error: "invalid interval" }, status: :bad_request }

    rows = Trade.connection.select_all(Trade.sanitize_sql([<<~SQL, interval.to_i, @market.id, limit]))
      SELECT date_bin(make_interval(secs => ?), created_at, TIMESTAMP '2000-01-01') AS time,
             (array_agg(price ORDER BY id))[1]      AS open,
             MAX(price)                             AS high,
             MIN(price)                             AS low,
             (array_agg(price ORDER BY id DESC))[1] AS close,
             SUM(quantity)                          AS volume
      FROM trades
      WHERE market_id = ?
      GROUP BY 1
      ORDER BY 1 DESC
      LIMIT ?
    SQL

    render json: rows.to_a.reverse
  end

  private

  def set_market
    @market = Market.find_by!(symbol: params[:symbol])
  end

  def limit = params.fetch(:limit, 20).to_i.clamp(1, 500)
end
```

#### Depth: sổ lệnh

Người dùng không cần thấy từng lệnh, mà cần biết **ở mỗi mức giá có tổng bao nhiêu**. Một câu <mark>GROUP BY price</mark> là đủ, khối lượng còn lại của mỗi lệnh là <mark>quantity - filled_quantity</mark>. Bên mua sắp giá giảm dần, bên bán tăng dần, để giá tốt nhất luôn đứng đầu.

```sh
./api.sh GET '/markets/BTC_USDT/depth?limit=3'
```
```json
{
  "bids": [["59624.46","0.1448"],["59623.41","0.0844"],["59621.51","0.0296"]],
  "asks": [["59656.3","0.1788"],["59656.75","0.2636"],["59662.76","0.0761"]]
}
```
Giá mua cao nhất 59624.46, giá bán thấp nhất 59656.30, spread khoảng 32 USDT.

Câu query này đọc từ DB nên chỉ hợp cho lúc mới mở trang. Cập nhật liên tục thì client nên nhận qua WebSocket ở bài sau, lấy thẳng từ sổ lệnh trong RAM của worker, không tốn query nào.

#### Trades

```sh
./api.sh GET '/markets/BTC_USDT/trades?limit=2'
```
```json
[
  {"id":272,"market":"BTC_USDT","price":"59624.46","quantity":"0.2895","quote_quantity":"17261.28117","taker_side":"sell","created_at":"2026-12-04T14:01:48.284Z"},
  {"id":271,"market":"BTC_USDT","price":"59624.92","quantity":"0.1253","quote_quantity":"7471.002476","taker_side":"sell","created_at":"2026-12-04T14:01:48.282Z"}
]
```
<mark>taker_side</mark> cho biết ai là người chủ động: <mark>sell</mark> nghĩa là có người bán vào lệnh mua đang chờ. Giao diện các sàn thường tô đỏ những trade này và tô xanh những trade có taker là bên mua.

#### Ticker: thống kê 24h

Một câu query với <mark>pick</mark> lấy cùng lúc giá cao nhất, thấp nhất, tổng khối lượng, số trade trong 24 giờ. Giá mở cửa là trade đầu tiên trong khoảng thời gian đó, giá hiện tại là trade mới nhất.

```sh
./api.sh GET /markets/BTC_USDT/ticker
```
```json
{"symbol":"BTC_USDT","last":"59624.46","open":"60006.42","high":"60031.67","low":"59624.46","volume":"25.8761","quote_volume":"1547726.664496","count":272,"change_percent":"-0.64"}
```

#### Candles: nến OHLCV

Mỗi cây nến gồm 5 con số trong một khoảng thời gian: **O**pen (giá trade đầu tiên), **H**igh, **L**ow, **C**lose (giá trade cuối cùng) và **V**olume.

Phần thú vị nằm trong câu SQL:
- <mark>date_bin(interval, created_at, origin)</mark> (có từ PostgreSQL 14) làm tròn thời điểm xuống đầu khoảng. Với khoảng 5 phút, trade lúc 14:03:27 rơi vào nến 14:00. Khác với <mark>date_trunc</mark> chỉ làm tròn được theo đơn vị cố định (phút, giờ), <mark>date_bin</mark> làm được với bất kỳ khoảng nào: 5 phút, 15 phút, 4 giờ.
- High, low, volume chỉ là <mark>MAX</mark>, <mark>MIN</mark>, <mark>SUM</mark>.
- Open và close khó hơn vì SQL không có hàm "lấy phần tử đầu tiên". Mẹo ở đây: <mark>array_agg(price ORDER BY id)</mark> gom giá trong nến thành một mảng theo đúng thứ tự khớp, rồi lấy phần tử <mark>[1]</mark>. Mảng trong PostgreSQL bắt đầu từ 1, không phải 0. Close làm giống vậy nhưng sắp ngược lại.
- <mark>make_interval(secs => ?)</mark> truyền số giây vào dưới dạng tham số, không ghép chuỗi vào SQL.

```sh
./api.sh GET '/markets/BTC_USDT/candles?interval=1m&limit=3'
```
```json
[
  {"time":"2026-12-04T14:02:00.000Z","open":"59899.57","high":"59922.81","low":"59506.59","close":"59879.7","volume":"47.9254"},
  {"time":"2026-12-04T14:03:00.000Z","open":"59884.33","high":"60590.2","low":"59834.65","close":"60590.2","volume":"50.587"},
  {"time":"2026-12-04T14:04:00.000Z","open":"60590.27","high":"60634.82","low":"60503.8","close":"60634.82","volume":"21.9234"}
]
```
Kết quả được đảo lại (<mark>rows.to_a.reverse</mark>) để nến cũ đứng trước, đúng thứ tự mà các thư viện vẽ biểu đồ cần.

Cách tính nến trực tiếp từ bảng trades này đơn giản và luôn đúng, nhưng sẽ chậm khi có hàng chục triệu trade. Sàn thật thường tính sẵn: mỗi lần có trade mới thì cập nhật cây nến hiện tại trong một bảng riêng, hoặc dùng TimescaleDB với continuous aggregate. Index <mark>[:market_id, :created_at]</mark> đã tạo ở bài 3 giúp các câu query theo khoảng thời gian không phải quét cả bảng.

Bài tiếp theo sẽ đẩy những dữ liệu này về client theo thời gian thực bằng WebSocket.
