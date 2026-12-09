---
layout: post
title:  "333. DevOps từ số 0 (Bài 9: DNS, cuốn danh bạ của Internet)."
date:   2026-12-06 13:08:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [DevOps, Networking]
image: assets/images/post_325/devops-nen-tang.jpg
series: devops-nen-tang
---
Máy tính nói chuyện bằng địa chỉ IP, con người nhớ tên. **DNS** (Domain Name System) đổi tên như `github.com` thành địa chỉ IP. Nó đơn giản tới mức người ta quên mất nó tồn tại, và quan trọng tới mức dân vận hành có câu đùa: *"Không phải DNS đâu. Không thể là DNS được. Hóa ra là DNS."*

#### Một lần tra tên đi qua những đâu

Khi bạn gõ `curl github.com`, chuyện xảy ra như sau:

![Đường đi của một lần tra DNS: app, resolver cục bộ, resolver đệ quy, root, TLD, authoritative]({{ site.baseurl }}/assets/images/post_333/dns.svg)

1. App hỏi **resolver cục bộ** trên chính máy (trên Ubuntu là `systemd-resolved`, nghe ở `127.0.0.53`). Nếu nó đã nhớ câu trả lời thì trả luôn.
2. Nếu chưa, nó hỏi một **resolver đệ quy**: của nhà mạng, của cloud, hoặc công cộng như `1.1.1.1` (Cloudflare), `8.8.8.8` (Google).
3. Resolver đệ quy, nếu cũng chưa nhớ, đi hỏi từ gốc: **root server** trả lời "tên `.com` thì hỏi các server này"; **TLD server** của `.com` trả lời "`github.com` thì hỏi các nameserver này"; cuối cùng **authoritative nameserver** của `github.com` (nơi chủ domain khai báo record) trả lời địa chỉ IP.
4. Câu trả lời đi ngược về, và **mỗi chặng đều ghi nhớ** (cache) nó trong một khoảng thời gian gọi là **TTL**.

Nhờ cache, phần lớn lần tra chỉ mất vài mili giây. Nhưng cũng chính cache là nguồn gốc của nhiều rắc rối, sẽ nói ở dưới.

#### Các loại record

Chủ domain khai báo các **record** trên nameserver của mình. Những loại hay dùng:

| Loại | Trỏ tới | Ví dụ |
|---|---|---|
| **A** | Một địa chỉ IPv4 | `todo.example.com → 203.0.113.10` |
| **AAAA** | Một địa chỉ IPv6 | `todo.example.com → 2001:db8::10` |
| **CNAME** | Một **tên** khác (bí danh) | `www.example.com → example.com` |
| **MX** | Server nhận email của domain | `example.com → 10 mail.example.com` |
| **TXT** | Một đoạn chữ bất kỳ | Xác minh quyền sở hữu domain, cấu hình chống giả mạo email (SPF, DKIM) |
| **NS** | Nameserver chịu trách nhiệm cho domain | `example.com → ns1.cloudflare.com` |
| **CAA** | CA nào được phép cấp chứng chỉ HTTPS | `example.com → 0 issue "letsencrypt.org"` |

Vài lưu ý:

- **CNAME** không trỏ tới IP mà trỏ tới một tên khác, resolver sẽ tra tiếp tên đó. Hay dùng khi trỏ về dịch vụ của bên thứ ba (load balancer AWS, CDN) vì IP của họ thay đổi.
- Domain gốc (`example.com`, gọi là **apex**) không được dùng CNAME theo chuẩn DNS. Nhiều nhà cung cấp DNS có tính năng riêng để lách (Route 53 gọi là *alias*, Cloudflare gọi là *CNAME flattening*).
- Một tên có thể có nhiều record A: client chọn một, đó là cách cân bằng tải đơn giản nhất.

#### dig: công cụ tra DNS

```bash
dig example.com
```
```
;; QUESTION SECTION:
;example.com.                   IN      A

;; ANSWER SECTION:
example.com.            80      IN      A       172.66.147.243
example.com.            80      IN      A       104.20.23.154

;; Query time: 12 msec
;; SERVER: 127.0.0.53#53(127.0.0.53) (UDP)
```

- **ANSWER SECTION**: câu trả lời. Số `80` là TTL còn lại, tính bằng giây.
- **SERVER**: resolver nào đã trả lời. Ở đây là resolver cục bộ trên máy.
- DNS dùng **UDP port 53** (TCP khi câu trả lời lớn).

Các cách dùng hay gặp:

```bash
dig +short example.com                # chỉ in IP
dig example.com AAAA                  # record IPv6
dig github.com MX +short              # server email
dig example.com NS +short             # nameserver của domain
dig www.github.com +noall +answer     # thấy cả chuỗi CNAME
dig @1.1.1.1 example.com              # hỏi thẳng một resolver cụ thể
dig @hera.ns.cloudflare.com example.com   # hỏi thẳng nameserver gốc của domain, bỏ qua mọi cache
dig +trace example.com                # đi lại toàn bộ hành trình từ root
```

Ví dụ chuỗi CNAME:

```
www.github.com.         3554    IN      CNAME   github.com.
github.com.             14      IN      A       20.205.243.166
```

So sánh câu trả lời của resolver bạn đang dùng với câu trả lời **từ chính nameserver của domain** (`dig @nameserver`) là cách nhanh nhất để biết vấn đề nằm ở record hay ở cache.

#### TTL và "đổi DNS rồi mà chưa ăn"

Bạn đổi record A của `todo.example.com` từ IP cũ sang IP mới. Đồng nghiệp ở công ty truy cập được ngay, còn bạn ở nhà vẫn vào server cũ. Lý do: resolver của nhà mạng nhà bạn đã cache câu trả lời cũ, và sẽ giữ nó cho tới khi **hết TTL**. Nếu TTL là 86400 (một ngày), bạn có thể phải đợi tới một ngày.

Không có "lan truyền" (propagation) nào cả, chỉ có cache hết hạn ở những thời điểm khác nhau. Vì vậy:

- **Trước khi chuyển server**, hạ TTL xuống thấp (ví dụ 300 giây) từ một ngày trước. Khi chuyển xong và ổn định, nâng TTL lên lại.
- Tra một domain **chưa tồn tại** rồi tạo nó ngay sau đó, câu trả lời "không tồn tại" cũng bị cache (negative caching, thời gian lấy từ record SOA). Tạo record trước, tra sau.
- Trình duyệt và hệ điều hành cũng có cache riêng. Trên máy lab, xóa cache bằng <mark>sudo resolvectl flush-caches</mark>.

#### /etc/hosts và chuyện dig không nói thật

Trước khi hỏi DNS, Linux tra file **/etc/hosts**:

```bash
cat /etc/hosts
```
```
127.0.0.1 localhost
127.0.1.1 lab
```

Thứ tự tra được quy định trong `/etc/nsswitch.conf`, dòng `hosts: files dns`: tra file trước, DNS sau. File này hữu ích để thử nghiệm: trỏ một tên về server mới trước khi đổi DNS thật.

Cái bẫy: **dig chỉ hỏi DNS, nó không đọc /etc/hosts**. App của bạn (curl, Python, Nginx...) thì có đọc. Muốn biết app thật sự sẽ nhận IP nào, dùng:

```bash
getent hosts example.com
```

#### Thử phá

Thêm một dòng sai vào `/etc/hosts` của máy lab:

```bash
echo "10.255.255.1 example.com" | sudo tee -a /etc/hosts
```

Rồi so sánh:

```bash
dig +short example.com
getent hosts example.com
curl --max-time 5 -sI https://example.com
```
```
172.66.147.243
104.20.23.154
10.255.255.1    example.com
curl: (28) Connection timed out after 5001 milliseconds
```

dig báo IP đúng, nhưng curl đi tới IP sai và timeout. Nếu chỉ tin dig, bạn sẽ mất cả buổi đi tìm lỗi ở firewall. Đây là tình huống thật: có ai đó thêm một dòng vào `/etc/hosts` lúc thử nghiệm rồi quên xóa. Nhớ dọn lại:

```bash
sudo sed -i '/example.com/d' /etc/hosts
```

#### Resolver trên Ubuntu: systemd-resolved

Mở `/etc/resolv.conf`, file mà mọi chương trình đọc để biết hỏi DNS ở đâu:

```
nameserver 127.0.0.53
options edns0 trust-ad
search .
```

Nó chỉ trỏ về `systemd-resolved` trên chính máy. Resolver thật phía sau xem bằng:

```bash
resolvectl status
resolvectl query github.com
```

Đừng sửa tay `/etc/resolv.conf`, nó được tạo tự động và sẽ bị ghi đè. Muốn đổi resolver cố định, cấu hình qua netplan (`/etc/netplan/`) hoặc `/etc/systemd/resolved.conf`.

#### Domain cho dự án

Ở bài 15 bạn sẽ cần một domain. Hai khái niệm thường bị lẫn:

- **Registrar**: nơi bạn mua (thuê) domain theo năm. Ví dụ Cloudflare, Namecheap, Porkbun, hoặc các nhà đăng ký tên miền `.vn`.
- **Nhà cung cấp DNS**: nơi chứa các record (nameserver authoritative). Có thể là chính registrar, hoặc nơi khác như Cloudflare, Route 53. Bạn chọn bằng cách khai báo record **NS** ở registrar.

Với dự án, chỉ cần tạo một record A, ví dụ `todo.example.com → IP của VPS`. Nếu chưa muốn mua domain, máy lab có thể dùng một tên giả qua `/etc/hosts` của **máy thật**:

```bash
# trên máy thật (macOS hoặc Linux)
echo "192.168.64.5 todo.lab" | sudo tee -a /etc/hosts
```

Thay `192.168.64.5` bằng IP máy lab trong <mark>multipass list</mark>. Bài 14 sẽ dùng tên `todo.lab` này với Nginx.

#### Thực hành

1. Dùng <mark>dig +trace</mark> với một domain bạn hay vào. Đếm xem đi qua bao nhiêu chặng, nameserver authoritative của nó là ai.
2. Tra record MX và TXT của domain công ty bạn hoặc một domain lớn. Bạn đoán được họ dùng dịch vụ email nào không?
3. Tra cùng một domain hai lần liên tiếp bằng <mark>dig</mark> và so sánh `Query time` và TTL. Giải thích.
4. Tra một tên không tồn tại, ví dụ <mark>dig khong-ton-tai-123.example.com</mark>. Tìm trạng thái `NXDOMAIN` trong output.
5. Trên máy thật, thêm `todo.lab` vào `/etc/hosts` như trên, rồi <mark>curl todo.lab:8000/health</mark>. Tại sao bị refused? (Gợi ý: bài 8.)

#### Tóm tắt

- DNS đổi tên thành IP qua chuỗi: resolver cục bộ, resolver đệ quy, root, TLD, nameserver authoritative. Mỗi chặng cache theo TTL.
- Record hay dùng: A, AAAA, CNAME, MX, TXT, NS. Domain gốc không dùng được CNAME chuẩn.
- <mark>dig</mark> để tra, <mark>dig @nameserver</mark> để bỏ qua cache, <mark>dig +trace</mark> để xem cả hành trình.
- "Chưa ăn DNS" là do cache chưa hết TTL. Hạ TTL trước khi chuyển server.
- dig không đọc `/etc/hosts`, app thì có. Dùng <mark>getent hosts</mark> để thấy đúng thứ app thấy.

Bài tiếp theo: **HTTP và HTTPS**, nhìn tận mắt một request đi và về.
