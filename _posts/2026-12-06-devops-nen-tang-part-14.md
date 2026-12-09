---
layout: post
title:  "338. DevOps từ số 0 (Bài 14: Nginx và reverse proxy)."
date:   2026-12-06 13:13:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [DevOps, Linux, Nginx]
image: assets/images/post_325/devops-nen-tang.jpg
series: devops-nen-tang
---
App todo đang nghe trên `127.0.0.1:8000`, không ai ngoài máy gọi được, và đó là chủ ý. Giờ ta đặt **Nginx** phía trước làm **reverse proxy**: Nginx nhận mọi request từ Internet ở port 80 (và 443 ở bài 15), rồi chuyển vào cho app. Đây là mô hình bạn sẽ gặp ở gần như mọi hệ thống, chỉ khác là sau này vị trí của Nginx có thể được thay bằng load balancer của AWS, Ingress của Kubernetes, hay Cloudflare.

#### Vì sao cần một reverse proxy

![Nginx đứng giữa Internet và app, chỉ Nginx nhìn ra ngoài]({{ site.baseurl }}/assets/images/post_338/reverse-proxy.svg)

- **Port đặc quyền**: chỉ root mở được port 80, 443. Nginx khởi động bằng root để mở port, rồi các process làm việc chạy bằng user `www-data`. App của bạn không bao giờ cần quyền root.
- **HTTPS ở một chỗ**: Nginx lo phần TLS (gọi là *TLS termination*), app chỉ nói HTTP thường.
- **Nhiều app trên một IP**: dựa vào header `Host` (bài 10), Nginx chuyển `todo.example.com` vào app này, `blog.example.com` vào app khác.
- **Che chắn cho app**: Nginx xử lý hàng chục nghìn kết nối chậm, giới hạn kích thước upload, giới hạn tốc độ, phục vụ file tĩnh rất nhanh. App chỉ phải xử lý những request đã "sạch".
- **Log thống nhất**: mọi request đi qua đều được ghi lại theo cùng một định dạng.

#### Cài đặt

```bash
sudo apt update
sudo apt install -y nginx
systemctl status nginx --no-pager | head -3
curl -s localhost | grep -o "<title>.*</title>"
```
```
● nginx.service - A high performance web server and a reverse proxy server
     Loaded: loaded (/usr/lib/systemd/system/nginx.service; enabled; preset: enabled)
     Active: active (running) since Sun 2026-12-06 15:02:11 +07; 4s ago
<title>Welcome to nginx!</title>
```

Xem cách Nginx chạy:

```bash
ps -o user,pid,ppid,cmd -C nginx
```
```
USER         PID    PPID CMD
root        3301       1 nginx: master process /usr/sbin/nginx -g daemon on; master_process on;
www-data    3302    3301 nginx: worker process
www-data    3303    3301 nginx: worker process
```

Process **master** chạy bằng root: đọc cấu hình, mở port. Các **worker** chạy bằng `www-data` và xử lý request. Mô hình quyền tối thiểu của bài 3, ngay trong một phần mềm.

Nếu đã bật ufw ở bài 12 với port 80 và 443, từ máy thật mở `http://192.168.64.5` sẽ thấy trang "Welcome to nginx!".

#### Cấu trúc file cấu hình

```
/etc/nginx/
├── nginx.conf            # cấu hình chung, gọi tới các file bên dưới
├── conf.d/               # cấu hình bổ sung, mọi file *.conf đều được nạp
├── sites-available/      # mỗi website một file
│   └── default
└── sites-enabled/        # symlink tới những site đang bật
    └── default -> /etc/nginx/sites-available/default
```

Kiểu `sites-available` + `sites-enabled` của Debian/Ubuntu cho phép bật, tắt một site bằng cách tạo hoặc xóa symlink, không phải xóa file cấu hình.

Hai lệnh bạn sẽ gõ sau mỗi lần sửa cấu hình, **luôn đi cùng nhau**:

```bash
sudo nginx -t && sudo systemctl reload nginx
```

<mark>nginx -t</mark> kiểm tra cú pháp. <mark>reload</mark> nạp cấu hình mới mà không ngắt kết nối đang có: master khởi động worker mới với cấu hình mới, worker cũ làm nốt request đang dở rồi thoát. Nếu cấu hình mới lỗi, reload bị từ chối và Nginx tiếp tục chạy với cấu hình cũ. Ngược lại <mark>restart</mark> dừng hẳn rồi chạy lại: cấu hình lỗi thì Nginx không lên được nữa, và mọi website trên server cùng chết.

#### Cấu hình reverse proxy cho app todo

Tạo `/etc/nginx/sites-available/todo`:

```bash
sudo tee /etc/nginx/sites-available/todo > /dev/null <<'EOF'
server {
    listen 80;
    server_name todo.lab;

    access_log /var/log/nginx/todo.access.log;
    error_log  /var/log/nginx/todo.error.log;

    client_max_body_size 1m;

    location / {
        proxy_pass http://127.0.0.1:8000;

        proxy_set_header Host              $host;
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;

        proxy_connect_timeout 3s;
        proxy_read_timeout    30s;
    }
}
EOF
sudo ln -s /etc/nginx/sites-available/todo /etc/nginx/sites-enabled/todo
sudo nginx -t && sudo systemctl reload nginx
```

Đọc từng phần:

- `server { ... }`: một website ("virtual host").
- `listen 80` + `server_name todo.lab`: nhận request tới port 80 có header `Host: todo.lab`. Request có `Host` khác rơi vào site mặc định.
- `access_log`, `error_log`: log riêng cho site này, dễ tìm hơn gộp chung.
- `client_max_body_size 1m`: body lớn hơn 1 MB bị trả về 413. Mặc định là 1 MB; app cho upload file thì phải tăng.
- `location /`: mọi đường dẫn bắt đầu bằng `/`, tức là tất cả.
- `proxy_pass`: chuyển request vào app.
- Bốn dòng `proxy_set_header`: khi đi qua proxy, app chỉ thấy kết nối từ `127.0.0.1` (chính Nginx). Các header này mang theo thông tin gốc: tên miền client đã gọi, IP thật của client, client dùng HTTP hay HTTPS. Thiếu chúng, app tạo link sai, ghi log sai IP, và mọi chức năng chặn theo IP đều vô dụng.
- `proxy_connect_timeout`, `proxy_read_timeout`: chờ kết nối tới app tối đa 3 giây, chờ app trả lời tối đa 30 giây.

Trên máy thật, nhờ dòng `todo.lab` đã thêm vào `/etc/hosts` ở bài 9:

```bash
curl todo.lab/health
curl -X POST todo.lab/todos -d '{"title": "Qua Nginx"}'
```
```
{"status": "ok"}
{"id": 5, "title": "Qua Nginx", "created_at": 1796545000}
```

Gọi bằng IP thì sao?

```bash
curl -s 192.168.64.5/health | head -3
```

Bạn nhận về trang HTML 404 của site `default`, vì header `Host` lúc này là `192.168.64.5`, không khớp `server_name` nào. Giả lập đúng tên miền: <mark>curl -H "Host: todo.lab" 192.168.64.5/health</mark>.

App vẫn chỉ nghe trên `127.0.0.1`. Nginx là cánh cửa duy nhất.

#### Đọc access log

```bash
sudo tail -3 /var/log/nginx/todo.access.log
```
```
192.168.64.1 - - [06/Dec/2026:15:10:02 +0700] "GET /health HTTP/1.1" 200 16 "-" "curl/8.7.1"
192.168.64.1 - - [06/Dec/2026:15:10:05 +0700] "POST /todos HTTP/1.1" 201 61 "-" "curl/8.7.1"
192.168.64.1 - - [06/Dec/2026:15:10:09 +0700] "GET /todos HTTP/1.1" 200 254 "-" "curl/8.7.1"
```

Định dạng "combined": IP client, thời gian, request line, mã trạng thái, số byte trả về, trang giới thiệu (referer), user agent. Theo cách đếm cột của awk ở bài 6: `$1` là IP, `$7` là đường dẫn, `$9` là mã trạng thái.

```bash
sudo awk '{print $9}' /var/log/nginx/todo.access.log | sort | uniq -c | sort -rn
sudo awk '{print $1}' /var/log/nginx/todo.access.log | sort | uniq -c | sort -rn | head
```

So với log của app (<mark>journalctl -u todo</mark>), app ghi IP là `127.0.0.1`, còn Nginx ghi IP thật `192.168.64.1` (máy thật nhìn từ máy lab). Đó là lý do cần header `X-Forwarded-For`.

#### Thử phá 1: 502 Bad Gateway

Dừng app, gọi qua Nginx:

```bash
sudo systemctl stop todo
curl -i todo.lab/health
```
```
HTTP/1.1 502 Bad Gateway
Server: nginx/1.24.0 (Ubuntu)
...
```

```bash
sudo tail -1 /var/log/nginx/todo.error.log
```
```
2026/12/06 15:20:41 [error] 3302#3302: *12 connect() failed (111: Connection refused) while connecting to upstream, client: 192.168.64.1, server: todo.lab, request: "GET /health HTTP/1.1", upstream: "http://127.0.0.1:8000/health", host: "todo.lab"
```

Dòng này kể đủ cả câu chuyện: Nginx (phía *client* của app, gọi app là *upstream*) cố kết nối tới `127.0.0.1:8000` và bị **refused** (bài 8): không ai nghe ở đó. Hướng debug tiếp theo rõ ràng: app có chạy không? Có nghe đúng port không?

Bật lại app: <mark>sudo systemctl start todo</mark>.

#### Thử phá 2: 504 Gateway Timeout

Giả lập một app bị treo: nhận kết nối nhưng không bao giờ trả lời. Dừng app, dùng nc nghe ở port 8000:

```bash
sudo systemctl stop todo
nc -lk 127.0.0.1 8000 > /dev/null &
time curl -s -o /dev/null -w "%{http_code}\n" -H "Host: todo.lab" localhost/health
```

Sau đúng 30 giây (`proxy_read_timeout`):

```
504
```

```
upstream timed out (110: Connection timed out) while reading response header from upstream
```

Kết nối được (`connect` không lỗi), nhưng app không trả lời kịp. Ngoài đời thật, 504 thường do một truy vấn database chậm, một API bên ngoài treo, hay app hết worker. Dọn dẹp: <mark>kill %1</mark> rồi <mark>sudo systemctl start todo</mark>.

So sánh hai lỗi:

| | 502 | 504 |
|---|---|---|
| Nginx kết nối được tới app? | Không | Có |
| Lỗi trong error.log | `connect() failed (111: Connection refused)` | `upstream timed out (110: Connection timed out)` |
| Hướng tìm | App có chạy không, đúng port không | App đang chậm hoặc treo ở đâu |

#### Thử phá 3: cấu hình sai

Xóa một dấu `;` trong file `todo`, ví dụ ở dòng `listen 80;`:

```bash
sudo nginx -t
```
```
nginx: [emerg] unexpected "server_name" in /etc/nginx/sites-enabled/todo:3
nginx: configuration file /etc/nginx/nginx.conf test failed
```

Nginx chỉ rõ file và dòng. Vì đã dùng `&&`, lệnh reload không chạy, website vẫn hoạt động với cấu hình cũ. Sửa lại trước khi làm gì khác.

#### Phục vụ file tĩnh

Nginx phục vụ file tĩnh (ảnh, CSS, JS) nhanh hơn nhiều so với app. Thêm vào trong khối `server`:

```nginx
    location /static/ {
        alias /var/www/todo/static/;
        expires 7d;
    }
```

```bash
sudo mkdir -p /var/www/todo/static
echo "xin chào" | sudo tee /var/www/todo/static/hello.txt
sudo nginx -t && sudo systemctl reload nginx
curl todo.lab/static/hello.txt
```

Request `/static/...` được Nginx trả thẳng từ đĩa, không đi vào app. Nếu gặp **403 Forbidden** ở đây, gần như chắc chắn là quyền file: worker chạy bằng `www-data` phải có `x` trên mọi thư mục dọc đường và `r` trên file. Kiểm tra bằng <mark>sudo -u www-data cat /var/www/todo/static/hello.txt</mark> và <mark>namei -l</mark> (bài 3).

#### Vài dòng bảo mật nên có

Trong `/etc/nginx/nginx.conf`, khối `http`, bỏ dấu `#` trước:

```nginx
server_tokens off;
```

Header `Server` sẽ chỉ còn `nginx`, không lộ phiên bản cho kẻ dò lỗ hổng.

Và trong khối `server` của site, chặn truy cập file ẩn (`.git`, `.env` lỡ để trong thư mục web):

```nginx
    location ~ /\.(?!well-known) {
        deny all;
    }
```

Biểu thức `(?!well-known)` chừa lại thư mục `/.well-known/`, nơi Let's Encrypt dùng để xác minh tên miền ở bài 15.

#### Thực hành

1. Đọc `/etc/nginx/nginx.conf` từ đầu đến cuối. Tìm dòng quy định user của worker, số worker, và nơi nạp các file trong `sites-enabled`.
2. Tắt site `default` (xóa symlink trong `sites-enabled`), reload. Giờ gọi bằng IP thì nhận được gì? (Gợi ý: khi không có `default_server`, Nginx dùng server đầu tiên khớp port.)
3. Thêm một site thứ hai `hello.lab` chỉ phục vụ một file `index.html` tĩnh, trên cùng port 80. Thêm tên vào `/etc/hosts` của máy thật và kiểm tra cả hai site cùng hoạt động.
4. Hạ `client_max_body_size` xuống `100`, gửi một POST có body dài hơn 100 byte. Mã trạng thái là gì?
5. Tạo lại lỗi 502, nhưng lần này bằng cách đổi `proxy_pass` sang port 8001. Thông báo trong error.log có khác không?

#### Tóm tắt

- Nginx làm reverse proxy: nhận request ở 80, 443, chuyển vào app nghe trên `127.0.0.1`. App không cần root, không lộ ra ngoài.
- Master chạy bằng root, worker chạy bằng `www-data`. File site ở `sites-available`, bật bằng symlink trong `sites-enabled`.
- Luôn chạy <mark>sudo nginx -t && sudo systemctl reload nginx</mark>.
- Gửi kèm `Host`, `X-Real-IP`, `X-Forwarded-For`, `X-Forwarded-Proto` cho app.
- 502 là không kết nối được app, 504 là app trả lời quá chậm. error.log nói rõ là trường hợp nào.
- 403 với file tĩnh thường là quyền file của `www-data`.

Bài tiếp theo: **Dự án: dựng server từ đầu**, ghép tất cả lại trên một VPS thật, với domain và HTTPS.
