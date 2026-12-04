---
layout: post
title:  "276. Xây dựng sàn giao dịch (Realtime với WebSocket)."
date:   2026-12-04 15:06:00 +0700
author: thach
categories: [Coding]
tags: [Ruby, Rails]
image: assets/images/post_276/exchange-realtime.png
series: build-exchange
---
Giá trên sàn thay đổi liên tục, không ai muốn bấm F5 để xem lệnh của mình đã khớp chưa. Bài này dùng **Action Cable** (WebSocket có sẵn trong Rails) để đẩy 3 loại dữ liệu về client:

| Kênh | Ai nghe được | Nội dung |
|---|---|---|
| <mark>MarketChannel</mark> | Ai cũng nghe được | Trade mới, sổ lệnh mới |
| <mark>UserChannel</mark> | Chỉ chủ tài khoản | Lệnh của mình thay đổi trạng thái |

#### Vì sao cần Redis

Dữ liệu được tạo ra trong **matching worker**, còn client lại kết nối WebSocket tới **Rails server**. Đây là 2 process khác nhau. Adapter mặc định của Action Cable ở môi trường development là <mark>async</mark>, chỉ chuyển tin trong cùng một process, nên worker broadcast thì server không nhận được gì. Cần một adapter dùng chung được giữa các process, ở đây là Redis (pub/sub):

```yaml
# config/cable.yml

development:
  adapter: redis
  url: <%= ENV.fetch("REDIS_URL") { "redis://localhost:6380/1" } %>
  channel_prefix: exchange_development

test:
  adapter: test

production:
  adapter: redis
  url: <%= ENV.fetch("REDIS_URL") { "redis://localhost:6379/1" } %>
  channel_prefix: exchange_production
```
Redis đã chạy sẵn trong OrbStack từ bài 1 (cổng 6380), gem <mark>redis</mark> cũng đã thêm từ đầu.

Ở development, cho phép kết nối từ client không phải trình duyệt (script Node không gửi header <mark>Origin</mark>):
```ruby
# config/environments/development.rb

config.action_cable.disable_request_forgery_protection = true
```
Ở production thì phải khai báo <mark>config.action_cable.allowed_request_origins</mark> với đúng domain của frontend.

#### Connection và channel

```ruby
# app/channels/application_cable/connection.rb

module ApplicationCable
  class Connection < ActionCable::Connection::Base
    identified_by :current_user

    # ws://localhost:3000/cable?token=...  (không có token vẫn xem được dữ liệu market)
    def connect
      self.current_user = User.find_by(api_token: request.params[:token]) if request.params[:token]
    end
  end
end
```
Trình duyệt không cho gắn header <mark>Authorization</mark> vào WebSocket, nên token đi qua query string. Ở production nên dùng token ngắn hạn riêng cho WebSocket, vì URL có thể bị ghi vào log.

```ruby
# app/channels/application_cable/channel.rb

module ApplicationCable
  class Channel < ActionCable::Channel::Base
  end
end
```

```ruby
# app/channels/market_channel.rb

# Dữ liệu công khai của một market: trade mới và sổ lệnh
class MarketChannel < ApplicationCable::Channel
  def subscribed
    market = Market.find_by(symbol: params[:symbol])
    market ? stream_from("market:#{market.symbol}") : reject
  end
end
```

```ruby
# app/channels/user_channel.rb

# Dữ liệu riêng của người dùng: trạng thái lệnh
class UserChannel < ApplicationCable::Channel
  def subscribed
    current_user ? stream_from("user:#{current_user.id}") : reject
  end
end
```
<mark>UserChannel</mark> không nhận tham số user id từ client. Nó lấy từ <mark>current_user</mark> đã xác thực ở connection, nên không ai nghe lén được lệnh của người khác bằng cách đổi id.

#### Broadcaster

Ở bài 5 chúng ta để <mark>Broadcaster</mark> rỗng. Giờ viết nó thật:
```ruby
# app/services/broadcaster.rb

# Đẩy dữ liệu realtime qua Action Cable (Redis pub/sub)
class Broadcaster
  def self.events(market, events)
    events.each do |type, record|
      case type
      when :trade then ActionCable.server.broadcast("market:#{market.symbol}", { type: "trade", trade: record.as_api })
      when :order then ActionCable.server.broadcast("user:#{record.user_id}", { type: "order", order: record.as_api })
      end
    end
  end

  def self.depth(market, book)
    ActionCable.server.broadcast("market:#{market.symbol}", {
      type: "depth",
      bids: book.depth("buy").map { |p, q| [p.to_s("F"), q.to_s("F")] },
      asks: book.depth("sell").map { |p, q| [p.to_s("F"), q.to_s("F")] }
    })
  end
end
```
Nhắc lại cách worker gọi nó:
```ruby
commands.each do |command|
  events = @settlement.process(command)   # transaction đã commit
  Broadcaster.events(@market, events)     # rồi mới đẩy
end
Broadcaster.depth(@market, @engine.book)  # sổ lệnh sau cả lô
```
- Trade và lệnh được đẩy **sau khi commit**. Client nhận được tin "lệnh đã khớp" thì chắc chắn trong DB lệnh đã khớp.
- Sổ lệnh được đẩy **một lần sau mỗi lô** command, lấy thẳng từ sổ lệnh trong RAM của engine. Lúc thị trường sôi động, một lô có thể có hàng trăm lệnh, đẩy sổ lệnh sau từng lệnh sẽ rất phí.

#### Client

Node 22 trở lên có sẵn <mark>WebSocket</mark>, không cần cài package nào. Action Cable dùng một giao thức JSON đơn giản: gửi lệnh <mark>subscribe</mark> kèm <mark>identifier</mark>, rồi nhận về các message có dạng <mark>{ identifier, message }</mark>.

```js
// client/watch.mjs
// node client/watch.mjs [TOKEN]
// Node 22+ có sẵn WebSocket, không cần cài thêm package
const token = process.argv[2];
const url = `ws://localhost:3000/cable${token ? `?token=${token}` : ""}`;
const ws = new WebSocket(url, ["actioncable-v1-json"]);

const subscribe = (params) =>
  ws.send(JSON.stringify({ command: "subscribe", identifier: JSON.stringify(params) }));

ws.onopen = () => {
  subscribe({ channel: "MarketChannel", symbol: "BTC_USDT" });
  if (token) subscribe({ channel: "UserChannel" });
};

ws.onmessage = ({ data }) => {
  const msg = JSON.parse(data);
  if (msg.type === "ping" || msg.type === "welcome") return;
  if (msg.type === "confirm_subscription") return console.log("subscribed", JSON.parse(msg.identifier).channel);

  const { message } = msg;
  if (message.type === "trade") {
    const t = message.trade;
    console.log(`TRADE  ${t.taker_side.padEnd(4)} ${t.quantity} @ ${t.price}`);
  } else if (message.type === "depth") {
    const fmt = (rows) => rows.slice(0, 3).map(([p, q]) => `${q}@${p}`).join("  ") || "-";
    console.log(`BOOK   bids: ${fmt(message.bids)} | asks: ${fmt(message.asks)}`);
  } else if (message.type === "order") {
    const o = message.order;
    console.log(`ORDER  #${o.id} ${o.side} ${o.status} filled ${o.filled_quantity}`);
  }
};
```
Ở trình duyệt thì dùng package <mark>@rails/actioncable</mark> sẽ tiện hơn, nó tự lo kết nối lại khi mất mạng.

Chạy client với token của Alice, rồi ở terminal khác cho Bob đặt bán và Alice mua:
```sh
node client/watch.mjs $A
```
```sh
TOKEN=$B ./api.sh POST /orders '{"market":"BTC_USDT","side":"sell","type":"limit","price":"61000","quantity":"0.2"}'
TOKEN=$A ./api.sh POST /orders '{"market":"BTC_USDT","side":"buy","type":"limit","price":"61000","quantity":"0.1"}'
```
Màn hình client:
```
subscribed UserChannel
subscribed MarketChannel
BOOK   bids: - | asks: 0.2@61000.0
TRADE  buy  0.1 @ 61000.0
ORDER  #10 buy filled filled 0.1
BOOK   bids: - | asks: 0.1@61000.0
```
Alice thấy lệnh bán của Bob xuất hiện trên sổ, thấy trade, thấy lệnh của mình chuyển sang <mark>filled</mark>, và sổ lệnh còn lại 0.1 BTC. Alice **không** nhận được cập nhật về lệnh của Bob, vì nó nằm trên kênh riêng của Bob.

#### Bot tạo dữ liệu

Tự gõ lệnh để test thì hơi chậm. Script dưới đây tạo vài "trader" ảo, đặt lệnh ngẫu nhiên quanh một mức giá dao động, đôi khi đặt lệnh market hoặc hủy lệnh cũ. Tất cả đi qua HTTP API như người dùng thật:

```ruby
# script/bot.rb
# ruby script/bot.rb [số giây]
# Vài "trader" ảo đặt lệnh ngẫu nhiên quanh một mức giá dao động, qua HTTP API.
require "net/http"
require "json"
require "securerandom"

API = URI("http://localhost:3000")
DURATION = (ARGV[0] || 30).to_i

def call(method, path, token: nil, body: nil)
  req = Net::HTTP.const_get(method.capitalize).new(path, "Content-Type" => "application/json")
  req["Authorization"] = "Bearer #{token}" if token
  req.body = body.to_json if body
  res = Net::HTTP.start(API.host, API.port) { it.request(req) }
  JSON.parse(res.body)
end

traders = Array.new(4) do
  token = call(:post, "/users", body: { email: "bot-#{SecureRandom.hex(4)}@example.com" })["api_token"]
  call(:post, "/deposits", token:, body: { asset: "BTC", amount: "50" })
  call(:post, "/deposits", token:, body: { asset: "USDT", amount: "5000000" })
  token
end

mid = 60_000.0
placed = 0
deadline = Time.now + DURATION
while Time.now < deadline
  mid *= 1 + rand(-0.0005..0.0005) # giá trôi ngẫu nhiên
  token = traders.sample
  side = %w[buy sell].sample

  if rand < 0.15
    # lệnh market: "ăn" thanh khoản trên sổ
    body = side == "buy" ? { quote_amount: rand(100..3000).to_s } : { quantity: (rand(1..500) / 10_000.0).to_s }
    call(:post, "/orders", token:, body: { market: "BTC_USDT", side:, type: "market", **body })
  else
    # lệnh limit: bên mua đặt dưới giá giữa, bên bán đặt trên, đôi khi vượt qua để khớp
    offset = rand(-20.0..60.0)
    price = side == "buy" ? mid - offset : mid + offset
    call(:post, "/orders", token:, body: { market: "BTC_USDT", side:, type: "limit",
                                           price: format("%.2f", price), quantity: (rand(1..5000) / 10_000.0).to_s })
  end
  placed += 1

  # thỉnh thoảng hủy lệnh cũ để sổ lệnh không phình to
  if rand < 0.1
    open = call(:get, "/orders?status=open", token:)
    call(:delete, "/orders/#{open.last["id"]}", token:) if open.any?
  end
  sleep rand(0.01..0.1)
end
puts "placed #{placed} orders"
```
Ở bot, giá được định dạng bằng <mark>format("%.2f", price)</mark> rồi mới gửi đi dưới dạng chuỗi, vì server chỉ nhận giá đúng bước 0.01.

```sh
ruby script/bot.rb 60
```
Client không cần token cũng xem được thị trường chạy:
```
TRADE  sell 0.4475 @ 60004.29
TRADE  sell 0.0336 @ 60004.29
TRADE  buy  0.0083 @ 60028.41
TRADE  sell 0.0222 @ 59995.57
BOOK   bids: 0.3415@59998.78  0.3162@59996.78  0.0746@59993.61 | asks: 0.1696@60187.79  0.1074@60222.18  0.2345@60231.28
BOOK   bids: 0.3231@59998.78  0.3162@59996.78  0.0746@59993.61 | asks: 0.1696@60187.79  0.1074@60222.18  0.2345@60231.28
```

#### Gửi cả sổ lệnh hay chỉ phần thay đổi?

Ở đây mỗi lần chúng ta gửi nguyên 20 mức giá tốt nhất mỗi bên (snapshot). Đơn giản, client chỉ cần vẽ lại. Sàn lớn thường gửi **phần thay đổi** (delta: "mức 60000 giờ còn 0.3") để tiết kiệm băng thông, kèm một số thứ tự tăng dần. Client lấy snapshot qua REST, rồi áp từng delta theo thứ tự. Nếu thấy số thứ tự bị nhảy cóc (mất một delta) thì lấy lại snapshot. Đây là một bài tập hay nếu các bro muốn làm tiếp.

Bài cuối của series sẽ kiểm tra xem sàn có thật sự đúng không: test bất biến, đối soát, đo hiệu năng, và những gì còn thiếu so với một sàn thật.
