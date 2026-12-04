---
layout: post
title:  "270. Xây dựng sàn giao dịch (Phân tích tính năng & kiến trúc)."
date:   2026-12-04 15:00:00 +0700
author: thach
categories: [Coding]
tags: [Ruby, Rails]
image: assets/images/post_270/exchange-overview.png
series: build-exchange
---
Series này sẽ cùng các bro code một **sàn giao dịch** cơ bản từ đầu: người dùng nạp tiền, đặt lệnh mua bán, hệ thống tự khớp lệnh, trả phí, và đẩy giá realtime về client. Bài đầu tiên chưa code nhiều, chủ yếu phân tích một sàn cần những gì, rồi chốt kiến trúc và dựng project.

> Đây là project để học. Một sàn thật cần giấy phép, kiểm toán, bảo mật nhiều lớp và đội vận hành 24/7. Đừng mang code trong series này đi chạy với tiền thật.

#### Vài khái niệm cần biết

**Market (cặp giao dịch).** Ví dụ <mark>BTC_USDT</mark>: mua bán BTC, định giá bằng USDT. BTC gọi là **base asset**, USDT là **quote asset**. Giá 60000 nghĩa là 1 BTC = 60000 USDT.

**Lệnh (order).** Có 2 loại chính:
- **Limit**: "tôi muốn mua 0.5 BTC với giá **tối đa** 60000". Nếu chưa ai bán rẻ như vậy, lệnh nằm chờ.
- **Market**: "mua ngay, giá nào cũng được". Lệnh ăn vào các lệnh đang chờ, khớp tới đâu hay tới đó, không bao giờ nằm chờ.

**Order book (sổ lệnh).** Danh sách các lệnh limit đang chờ, chia 2 bên:

```
        ASKS (bán)            giá       khối lượng
                              60200     0.8
                              60100     0.5
                              60000     1.2   <- giá bán thấp nhất (best ask)
        -------------------- spread = 60000 - 59950 = 50
                              59950     0.3   <- giá mua cao nhất (best bid)
                              59900     2.0
        BIDS (mua)            59800     0.7
```

**Maker / Taker.** Lệnh đang nằm trên sổ là **maker** (người tạo thanh khoản). Lệnh mới đến và khớp ngay với nó là **taker** (người lấy thanh khoản). Sàn thường lấy phí taker cao hơn maker để khuyến khích người ta đặt lệnh chờ.

**Price-time priority.** Quy tắc khớp lệnh phổ biến nhất: giá tốt hơn được khớp trước, cùng giá thì ai đến trước khớp trước. Giá khớp luôn là **giá của maker**.

Ví dụ với sổ lệnh ở trên, một lệnh mua limit 1.5 BTC giá 60100 đến:

| Bước | Khớp với | Giá | Khối lượng |
|---|---|---|---|
| 1 | Lệnh bán ở 60000 | 60000 | 1.2 |
| 2 | Lệnh bán ở 60100 | 60100 | 0.3 |

Lệnh mua khớp đủ 1.5 BTC, trả ít hơn dự kiến vì một phần khớp ở 60000. Nếu lệnh mua 2 BTC thì sau khi ăn hết 1.7 BTC (đến hết mức 60100), 0.3 BTC còn lại sẽ nằm chờ trên sổ ở giá 60100, trở thành best bid mới.

#### Một sàn cần những tính năng gì

| Nhóm | Tính năng | Trong series? |
|---|---|---|
| Tài khoản | Đăng ký, API token | Có (đơn giản) |
| | KYC, 2FA, phân quyền | Không |
| Ví | Số dư từng tài sản, chia **available** (dùng được) và **locked** (đang treo cho lệnh) | Có |
| | Nạp / rút | Có (giả lập) |
| | Ví blockchain thật, hot/cold wallet | Không |
| Giao dịch | Đặt lệnh limit, market | Có |
| | Time in force: GTC (chờ tới khi khớp hoặc hủy), IOC (khớp được bao nhiêu thì khớp, phần còn lại hủy) | Có |
| | Hủy lệnh, xem lịch sử lệnh | Có |
| | Phí maker / taker | Có |
| | Lệnh stop: stop-loss, take-profit | Có |
| | Margin: vay để giao dịch | Có |
| | Futures vĩnh cửu: đòn bẩy, funding, thanh lý | Có |
| Khớp lệnh | Matching engine theo price-time priority | Có |
| | Chống tự khớp lệnh (self-trade prevention) | Có |
| | Nhiều market chạy song song | Có |
| Dữ liệu thị trường | Sổ lệnh (depth), lịch sử khớp (trades), thống kê 24h (ticker), nến (candles) | Có |
| Realtime | Đẩy trade, sổ lệnh, trạng thái lệnh qua WebSocket | Có |
| An toàn | Sổ cái (ledger) ghi lại mọi thay đổi số dư | Có |
| | Đối soát, kiểm tra bất biến | Có |
| | Rate limit | Có |
| | Giám sát thị trường (wash trading, thao túng giá) | Không |

Phần "Không" sẽ được nhắc lại ở bài 8: những thứ cần thêm trước khi nghĩ tới chuyện chạy thật. Bài cuối (bài 12) phân tích sàn kiếm tiền từ những tính năng trên như thế nào.

#### Kiến trúc

Bài toán khó nhất của sàn là **khớp lệnh phải tuần tự**. Nếu 2 request mua cùng lúc ăn vào cùng một lệnh bán, cả hai không thể cùng khớp được. Các sàn lớn giải quyết bằng cách cho mỗi market **một luồng duy nhất** xử lý lệnh theo thứ tự, giữ sổ lệnh trong RAM. Series này làm theo hướng đó:

```
  Client ──HTTP──> Rails API ──────────────┐
                    │ kiểm tra, lock tiền   │
                    │ ghi order + command   ▼
                    │                  PostgreSQL ◄────────────┐
                    │                       │ NOTIFY           │ trades, số dư,
                    │                       ▼                  │ trạng thái lệnh
                    │              Matching worker (1/market) ─┘
                    │              sổ lệnh trong RAM
                    │                       │ broadcast
                    ▼                       ▼
  Client <──WebSocket── Action Cable <── Redis
```

1. **API** chỉ kiểm tra lệnh, **lock tiền** của người đặt, rồi ghi lệnh vào bảng <mark>engine_commands</mark> (một hàng đợi). API **không tự khớp lệnh**.
2. **Matching worker** (mỗi market đúng một process) đọc command theo thứ tự, đưa vào engine trong RAM, rồi ghi kết quả (trade, số dư, trạng thái lệnh) xuống DB trong một transaction.
3. Sau khi ghi xong, worker đẩy dữ liệu qua **Action Cable + Redis** để client nhận realtime.

Vài quyết định quan trọng:
- **Hàng đợi nằm ngay trong PostgreSQL** thay vì Kafka hay Redis Stream. Lệnh và command được ghi trong cùng một transaction nên không bao giờ có chuyện "đã lock tiền mà mất lệnh". Postgres <mark>LISTEN/NOTIFY</mark> giúp worker biết có lệnh mới ngay mà không phải hỏi liên tục.
- **Không bao giờ dùng float cho tiền.** <mark>0.1 + 0.2</mark> trong float là <mark>0.30000000000000004</mark>. Chúng ta dùng cột <mark>decimal(36, 18)</mark> và <mark>BigDecimal</mark> trong Ruby, trả JSON dạng chuỗi.
- **Mọi thay đổi số dư đều đi qua sổ cái.** Có sổ cái thì lúc nào cũng đối chiếu được: số dư hiện tại phải bằng tổng các bút toán.

#### Dữ liệu chính

| Bảng | Ý nghĩa |
|---|---|
| users | Người dùng, API token |
| assets | Tài sản (BTC, USDT) và số chữ số thập phân |
| accounts | Số dư của một user cho một asset: available, locked |
| ledger_entries | Sổ cái: mỗi lần số dư thay đổi là một dòng |
| markets | Cặp giao dịch, bước giá, bước khối lượng, phí |
| orders | Lệnh, trạng thái, đã khớp bao nhiêu, đang lock bao nhiêu |
| trades | Mỗi lần khớp giữa 2 lệnh |
| engine_commands | Hàng đợi lệnh cho matching worker |
| positions | Vị thế futures (từ bài 11) |

#### Lộ trình series

1. Phân tích tính năng & kiến trúc (bài này)
2. Ví, số dư & sổ cái
3. Market & đặt lệnh
4. Matching engine
5. Worker & thanh toán
6. Dữ liệu thị trường
7. Realtime với WebSocket
8. Kiểm thử, hiệu năng & vận hành
9. Lệnh stop: stop-loss, take-profit
10. Margin: vay để giao dịch
11. Futures vĩnh cửu: đòn bẩy, funding, thanh lý
12. Sàn kiếm tiền bằng cách nào

#### Dựng project

Version sử dụng: Ruby 3.4, Rails 8.1, PostgreSQL 17, Redis 7. Postgres và Redis chạy bằng Docker trên **OrbStack** (xem lại [bài 263]({{ site.baseurl }}/orbstack-docker/) nếu chưa cài).

```sh
rails new exchange --api -d postgresql -T
cd exchange
bundle add redis
bundle add rspec-rails --group "development,test"
bin/rails g rspec:install
```

Tạo file <mark>compose.yml</mark> ở thư mục gốc:
```yaml
# compose.yml

services:
  postgres:
    image: postgres:17-alpine
    environment:
      POSTGRES_USER: exchange
      POSTGRES_PASSWORD: exchange
    ports:
      - "5433:5432"
    volumes:
      - pgdata:/var/lib/postgresql/data

  redis:
    image: redis:7-alpine
    ports:
      - "6380:6379"

volumes:
  pgdata:
```
Tôi dùng cổng 5433 và 6380 để không đụng Postgres hay Redis đã cài sẵn trên máy. Nếu máy các bro chưa có gì chạy ở 5432 và 6379 thì dùng cổng mặc định cũng được.

Khai báo kết nối trong <mark>config/database.yml</mark>:
```yaml
# config/database.yml

default: &default
  adapter: postgresql
  encoding: unicode
  max_connections: <%= ENV.fetch("RAILS_MAX_THREADS") { 5 } %>
  host: localhost
  port: 5433
  username: exchange
  password: exchange
```

Chạy container và tạo database:
```sh
docker compose up -d
bin/rails db:create
```
```
Created database 'exchange_development'
Created database 'exchange_test'
```

Mở OrbStack sẽ thấy 2 container <mark>exchange-postgres-1</mark> và <mark>exchange-redis-1</mark> đang chạy. Bài tiếp theo chúng ta sẽ làm phần nền móng quan trọng nhất của sàn: ví và sổ cái.
