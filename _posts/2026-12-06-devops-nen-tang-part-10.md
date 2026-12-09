---
layout: post
title:  "334. DevOps từ số 0 (Bài 10: HTTP và HTTPS)."
date:   2026-12-06 13:09:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [DevOps, Networking]
image: assets/images/post_325/devops-nen-tang.jpg
series: devops-nen-tang
---
Gần như mọi thứ bạn vận hành đều nói **HTTP**: web, API, health check, webhook, cả API của AWS và Kubernetes. Bài này mổ xẻ một request HTTP bằng <mark>curl</mark>, học cách đọc mã trạng thái để biết lỗi nằm ở đâu, rồi xem **HTTPS** thêm gì vào và vì sao chứng chỉ hết hạn có thể làm sập cả hệ thống.

#### Một request HTTP trông như thế nào

HTTP là giao thức dạng chữ: client gửi một **request**, server trả về một **response**. Xem tận mắt bằng `curl -v` (verbose) gọi app todo:

```bash
curl -v -X POST localhost:8000/todos -H "Content-Type: application/json" -d '{"title": "Đọc bài HTTP"}'
```
```
* Host localhost:8000 was resolved.
*   Trying 127.0.0.1:8000...
* Connected to localhost (127.0.0.1) port 8000
> POST /todos HTTP/1.1
> Host: localhost:8000
> User-Agent: curl/8.5.0
> Accept: */*
> Content-Type: application/json
> Content-Length: 29
>
< HTTP/1.1 201 Created
< Server: BaseHTTP/0.6 Python/3.12.3
< Date: Sun, 06 Dec 2026 07:50:12 GMT
< Content-Type: application/json; charset=utf-8
< Content-Length: 64
<
{"id": 4, "title": "Đọc bài HTTP", "created_at": 1796543412}
```

Ba loại dòng:

- `*`: curl kể nó đang làm gì: tra tên, kết nối TCP tới IP và port nào.
- `>`: những gì curl **gửi đi**. Dòng đầu là **request line**: method (`POST`), đường dẫn (`/todos`), phiên bản. Sau đó là các **header**, một dòng trống, rồi **body**.
- `<`: những gì server **trả về**. Dòng đầu là **status line** với mã trạng thái `201 Created`, rồi header, dòng trống, body.

Chỉ có vậy. Mọi framework web, mọi API phức tạp đến đâu, cuối cùng cũng là mấy dòng chữ này đi qua một kết nối TCP.

#### Method

| Method | Dùng để | Gọi lại nhiều lần có sao không |
|---|---|---|
| `GET` | Lấy dữ liệu | Không sao |
| `POST` | Tạo mới, hoặc hành động bất kỳ | Có thể tạo trùng |
| `PUT` | Thay toàn bộ một tài nguyên | Không sao |
| `PATCH` | Sửa một phần | Tùy |
| `DELETE` | Xóa | Không sao |
| `HEAD` | Như GET nhưng chỉ lấy header | Không sao |

Cột cuối quan trọng với người vận hành: load balancer và client có thể **tự gửi lại** request khi mạng chập chờn. Gửi lại GET thì vô hại, gửi lại POST "thanh toán" thì có thể trừ tiền hai lần.

#### Mã trạng thái: lỗi nằm ở đâu

Chữ số đầu cho biết nhóm:

| Nhóm | Nghĩa là | Ai sai |
|---|---|---|
| **2xx** | Thành công | |
| **3xx** | Chuyển hướng, đi chỗ khác mà lấy | |
| **4xx** | Request có vấn đề | Phía client |
| **5xx** | Server gặp lỗi | Phía server |

Những mã bạn sẽ gặp hằng ngày:

| Mã | Tên | Thường do |
|---|---|---|
| 200 | OK | |
| 201 | Created | Tạo mới thành công |
| 301 / 302 | Moved | Chuyển hướng, xem header `Location`. Ví dụ HTTP sang HTTPS |
| 304 | Not Modified | Client đã có bản cache còn mới |
| 400 | Bad Request | Body sai định dạng |
| 401 | Unauthorized | Chưa đăng nhập, thiếu hoặc sai token |
| 403 | Forbidden | Đã biết bạn là ai, nhưng không có quyền. Với Nginx còn có thể là do quyền file trên đĩa |
| 404 | Not Found | Sai đường dẫn, hoặc sai `Host` nên vào nhầm site |
| 405 | Method Not Allowed | Gọi GET vào chỗ chỉ nhận POST |
| 413 | Payload Too Large | Upload file vượt giới hạn của Nginx |
| 429 | Too Many Requests | Bị giới hạn tốc độ (rate limit) |
| 500 | Internal Server Error | App bị lỗi (exception). Đọc log của app |
| **502** | **Bad Gateway** | Proxy (Nginx, load balancer) **không kết nối được** tới app phía sau: app chết, sai port |
| **503** | **Service Unavailable** | Không có app nào sẵn sàng nhận request: đang deploy, quá tải, bảo trì |
| **504** | **Gateway Timeout** | Proxy kết nối được nhưng app **trả lời quá chậm** |

Ba mã cuối là của người vận hành. Khi có một proxy đứng trước app, 500 nghĩa là app đã nhận request nhưng chạy lỗi, còn 502, 503, 504 nghĩa là request **chưa tới được app** hoặc tới nhưng app không kịp trả lời. Bài 14 sẽ tạo ra 502 bằng tay.

#### Header quan trọng

| Header | Ý nghĩa |
|---|---|
| `Host` | Tên miền client muốn vào. Một server, một IP có thể phục vụ hàng trăm website, và dựa vào header này để chọn (virtual host) |
| `Content-Type` | Body là gì: `application/json`, `text/html`... |
| `Content-Length` | Body dài bao nhiêu byte |
| `Authorization` | Thông tin xác thực, ví dụ `Bearer <token>` |
| `Cookie` / `Set-Cookie` | Phiên đăng nhập của trình duyệt |
| `Location` | Đi tới đâu, đi kèm mã 3xx |
| `Cache-Control` | Được cache bao lâu |
| `X-Forwarded-For` | IP thật của client, do proxy thêm vào (bài 14) |

`Host` là header hay gây nhầm lẫn nhất. Gọi bằng IP thay vì tên miền, server không biết bạn muốn site nào và trả về site mặc định, thường là 404 hoặc trang "Welcome to nginx". Giả lập một tên miền khi gọi bằng IP:

```bash
curl -H "Host: todo.example.com" http://203.0.113.10/health
```

#### Bộ đồ nghề curl

```bash
curl -i URL                  # in kèm header của response
curl -I URL                  # chỉ header (gửi HEAD)
curl -v URL                  # toàn bộ quá trình
curl -L URL                  # đi theo chuyển hướng 3xx
curl -s URL                  # im lặng, không thanh tiến trình
curl -f URL                  # exit code khác 0 nếu mã trạng thái >= 400, dùng trong script
curl --max-time 5 URL        # tối đa 5 giây
curl -H "Authorization: Bearer abc" URL
curl -X DELETE URL
curl -d @data.json URL       # body lấy từ file
curl -o /dev/null -s -w "%{http_code}\n" URL    # chỉ in mã trạng thái
curl --resolve todo.example.com:443:203.0.113.10 https://todo.example.com/   # ép tên miền về một IP, không cần sửa DNS
```

`--resolve` cực kỳ hữu ích khi chuyển server: kiểm tra server mới với đúng tên miền và đúng chứng chỉ HTTPS trước khi đổi DNS.

Health check đơn giản cho script:

```bash
if curl -fsS --max-time 3 localhost:8000/health > /dev/null; then
  echo "app ổn"
else
  echo "app có vấn đề"
fi
```

#### Request chậm ở đoạn nào

Một request HTTPS đi qua nhiều bước, mỗi bước có thể là thủ phạm:

![Dòng thời gian một request HTTPS: DNS, TCP, TLS, chờ server xử lý, tải nội dung]({{ site.baseurl }}/assets/images/post_334/https-request.svg)

curl đo từng bước bằng `-w`:

```bash
curl -s -o /dev/null -w "dns=%{time_namelookup} tcp=%{time_connect} tls=%{time_appconnect} ttfb=%{time_starttransfer} total=%{time_total}\n" https://example.com
```
```
dns=0.059595 tcp=0.090164 tls=0.130827 ttfb=0.167496 total=0.167700
```

Các con số là **thời điểm tích lũy** tính từ lúc bắt đầu, tính bằng giây:

- DNS mất 60 ms.
- Bắt tay TCP: 90 − 60 = 30 ms, gần bằng một vòng đi về tới server.
- Bắt tay TLS: 131 − 90 = 41 ms.
- Chờ byte đầu tiên (TTFB): 167 − 131 = 36 ms, đây là thời gian **server xử lý**.

Nếu TTFB chiếm phần lớn, app (hoặc database phía sau) chậm. Nếu DNS hay TCP chậm, vấn đề nằm ở mạng. Chỉ một dòng lệnh mà chia đôi được phạm vi nghi ngờ.

#### HTTPS: HTTP bọc trong TLS

HTTP gửi mọi thứ dạng chữ thường: ai đứng giữa đường (Wi-Fi quán cà phê, nhà mạng) đều đọc được mật khẩu, token, cookie, và sửa được nội dung. **HTTPS** là HTTP chạy bên trong một kết nối **TLS**, mang lại ba thứ:

1. **Mã hóa**: người đứng giữa không đọc được.
2. **Toàn vẹn**: không sửa được nội dung mà không bị phát hiện.
3. **Xác thực**: bạn chắc chắn đang nói chuyện với đúng `github.com`, không phải kẻ giả mạo.

Điều thứ ba nhờ **chứng chỉ** (certificate). Server đưa ra một chứng chỉ nói "tôi là `example.com`", được ký bởi một **CA** (Certificate Authority, tổ chức cấp chứng chỉ). Máy bạn có sẵn danh sách các CA đáng tin (trust store, trên Ubuntu ở `/etc/ssl/certs`). Nếu chữ ký hợp lệ, tên khớp, còn hạn, kết nối được chấp nhận.

Xem chứng chỉ bằng curl:

```bash
curl -svo /dev/null https://example.com 2>&1 | grep -A 6 "Server certificate"
```
```
* Server certificate:
*  subject: CN=example.com
*  start date: Nov 24 23:48:34 2026 GMT
*  expire date: Feb 22 23:53:08 2027 GMT
*  subjectAltName: host "example.com" matched cert's "example.com"
*  issuer: C=US; O=SSL Corporation; CN=Cloudflare TLS Issuing ECC CA 3
*  SSL certificate verify ok.
```

Hoặc bằng openssl, công cụ chuyên dụng hơn:

```bash
openssl s_client -connect example.com:443 -servername example.com < /dev/null 2>/dev/null \
  | openssl x509 -noout -subject -issuer -dates -ext subjectAltName
```
```
subject=CN = example.com
issuer=C = US, O = SSL Corporation, CN = Cloudflare TLS Issuing ECC CA 3
notBefore=Nov 24 23:48:34 2026 GMT
notAfter=Feb 22 23:53:08 2027 GMT
X509v3 Subject Alternative Name:
    DNS:example.com, DNS:*.example.com
```

- **Subject Alternative Name (SAN)**: danh sách tên miền chứng chỉ hợp lệ. `*.example.com` là chứng chỉ wildcard, dùng cho mọi tên con.
- **notAfter**: ngày hết hạn. Chứng chỉ ngày nay sống ngắn, khoảng 90 ngày, và đang được rút ngắn dần, nên **gia hạn tự động** là bắt buộc. Bài 15 sẽ để Let's Encrypt lo việc này.
- `-servername` gửi **SNI**: tên miền client muốn vào, gửi ngay lúc bắt tay TLS, để server có nhiều site chọn đúng chứng chỉ (giống header `Host`, nhưng ở tầng TLS).

#### Lỗi HTTPS hay gặp

| curl báo | Nghĩa là |
|---|---|
| `SSL certificate problem: certificate has expired` | Chứng chỉ hết hạn. Gia hạn tự động đã hỏng từ lâu mà không ai biết |
| `no alternative certificate subject name matches target host name` | Tên miền không có trong SAN: gọi bằng IP, hoặc server trả nhầm chứng chỉ của site khác |
| `SSL certificate problem: unable to get local issuer certificate` | Không xác minh được CA: chứng chỉ tự ký, hoặc server quên gửi chứng chỉ trung gian (chain) |

`curl -k` bỏ qua mọi kiểm tra chứng chỉ. Dùng để chẩn đoán thì được, nhưng **không bao giờ để `-k` (hay `verify=False`) trong script hay code production**: bạn vừa tắt chính thứ bảo vệ bạn khỏi kẻ giả mạo.

#### HTTP/2 và HTTP/3

Gọi <mark>curl -I https://github.com</mark>, dòng đầu là `HTTP/2 200`. HTTP/2 gửi nhiều request song song trên một kết nối, header được nén. HTTP/3 chạy trên QUIC (dựa trên UDP) để kết nối nhanh hơn trên mạng di động. Ý nghĩa của method, mã trạng thái, header vẫn giữ nguyên, nên mọi thứ trong bài vẫn đúng.

#### Thực hành

1. Gọi app todo với một đường dẫn không tồn tại, một method không hỗ trợ (<mark>curl -X DELETE localhost:8000/todos</mark>) và một body sai. Ghi lại mã trạng thái của từng trường hợp.
2. Gọi <mark>curl -I http://github.com</mark> (không có s). Mã trạng thái và header `Location` là gì? Thêm `-L` và so sánh.
3. Đo thời gian tới ba website khác nhau bằng lệnh `-w` ở trên. Site nào chậm nhất, và chậm ở bước nào?
4. Viết một lệnh in ra **số ngày còn lại** trước khi chứng chỉ của một domain hết hạn (gợi ý: lấy `notAfter`, dùng <mark>date -d "..." +%s</mark> để đổi ra giây). Đây là một kiểm tra đáng chạy hằng ngày.
5. Thử <mark>curl https://expired.badssl.com</mark> và <mark>curl https://wrong.host.badssl.com</mark> để thấy lỗi chứng chỉ thật.

#### Tóm tắt

- HTTP là request (method, đường dẫn, header, body) và response (mã trạng thái, header, body), dạng chữ, đọc được bằng <mark>curl -v</mark>.
- 4xx là lỗi phía client, 5xx phía server. Sau proxy: 502 là không kết nối được app, 503 là không có app sẵn sàng, 504 là app trả lời quá chậm.
- Header `Host` chọn website. <mark>curl -H "Host: ..."</mark> và <mark>--resolve</mark> giúp thử server trước khi đổi DNS.
- <mark>curl -w</mark> chia thời gian request thành DNS, TCP, TLS, chờ server.
- HTTPS = HTTP + TLS: mã hóa, toàn vẹn, xác thực bằng chứng chỉ do CA ký. Chứng chỉ sống ngắn, phải gia hạn tự động. Không dùng `-k` trong production.

Bài tiếp theo: **SSH**, cửa chính để vào mọi server.
