---
layout: post
title:  "332. DevOps từ số 0 (Bài 8: Mạng: IP, port, TCP và UDP)."
date:   2026-12-06 13:07:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [DevOps, Networking]
image: assets/images/post_325/devops-nen-tang.jpg
series: devops-nen-tang
---
"App chạy ngon trên máy tôi, nhưng gọi từ ngoài vào không được." Câu này bạn sẽ nghe hàng tuần. Gần như lúc nào nguyên nhân cũng nằm ở một trong vài chỗ: app nghe sai địa chỉ, sai port, firewall chặn, hoặc DNS trỏ sai. Bài này và ba bài tiếp theo giúp bạn tìm ra chỗ đó.

#### Bốn tầng, một bức thư

Hình dung gửi một bức thư: nội dung thư nằm trong phong bì ghi số phòng, phong bì đó nằm trong một bao lớn ghi địa chỉ tòa nhà, bao lớn được xe chở đi trên đường. Mạng máy tính chia việc theo cùng cách đó, thành các **tầng**:

![Bốn tầng mạng: Application, Transport, Internet, Link, và mỗi tầng bọc dữ liệu của tầng trên]({{ site.baseurl }}/assets/images/post_332/tang-mang.svg)

| Tầng | Trả lời câu hỏi | Ví dụ | Bạn debug bằng |
|---|---|---|---|
| Application | Nói chuyện với nhau bằng ngôn ngữ gì | HTTP, DNS, SSH | <mark>curl</mark>, <mark>dig</mark>, <mark>ssh -v</mark> |
| Transport | Gửi tới **chương trình** nào trên máy (port), có đảm bảo tới nơi không | TCP, UDP | <mark>ss</mark>, <mark>nc</mark> |
| Internet | Gửi tới **máy** nào (địa chỉ IP), đi đường nào | IP, ICMP | <mark>ip</mark>, <mark>ping</mark>, <mark>traceroute</mark> |
| Link | Đi trên dây cáp, sóng Wi-Fi thế nào trong một mạng nội bộ | Ethernet, Wi-Fi | Hiếm khi cần với server cloud |

Khi debug, đi **từ dưới lên**: máy có tới được máy kia không (IP), rồi port có mở không (TCP), rồi app có trả lời đúng không (HTTP). Mỗi tầng chỉ hoạt động khi tầng bên dưới đã ổn.

#### Địa chỉ IP

Mỗi máy trong mạng có một **địa chỉ IP**. IPv4 gồm bốn số từ 0 đến 255, ví dụ `192.168.64.5`.

```bash
ip addr
```
```
1: lo: <LOOPBACK,UP,LOWER_UP> mtu 65536 ...
    inet 127.0.0.1/8 scope host lo
2: enp0s1: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 ...
    inet 192.168.64.5/24 metric 100 brd 192.168.64.255 scope global dynamic enp0s1
```

Máy lab có hai "card mạng":

- `lo` (loopback) với địa chỉ `127.0.0.1`: một mạng ảo chỉ nằm trong chính máy này. `localhost` là tên của `127.0.0.1`. Gửi gì tới đây thì không bao giờ ra khỏi máy.
- `enp0s1` với `192.168.64.5`: card nối ra mạng ảo giữa máy lab và máy thật của bạn. Tên card và địa chỉ trên máy bạn có thể khác. <mark>multipass list</mark> trên máy thật cũng in ra địa chỉ này.

**`/24` là gì?** Đó là ký hiệu **CIDR**, cho biết bao nhiêu bit đầu là phần "tên mạng". `/24` nghĩa là 24 bit đầu (ba số đầu, `192.168.64`) cố định, số cuối thay đổi được: mạng này gồm `192.168.64.0` tới `192.168.64.255`. Vài giá trị hay gặp:

| CIDR | Số địa chỉ | Ví dụ | Hay dùng cho |
|---|---|---|---|
| `/32` | 1 | `203.0.113.10/32` | Đúng một máy, ví dụ chỉ cho IP văn phòng vào SSH |
| `/24` | 256 | `10.0.1.0/24` | Một subnet trong VPC |
| `/16` | 65.536 | `10.0.0.0/16` | Cả một VPC trên AWS |
| `/0` | Tất cả | `0.0.0.0/0` | "Mọi nơi trên Internet" trong luật firewall |

Bạn sẽ gặp CIDR liên tục khi cấu hình firewall, security group, VPC.

#### IP riêng và IP công khai

Một số dải địa chỉ được dành riêng cho **mạng nội bộ**, không bao giờ xuất hiện trên Internet:

- `10.0.0.0/8`
- `172.16.0.0/12` (tức `172.16.x.x` tới `172.31.x.x`)
- `192.168.0.0/16`

Máy tính ở nhà bạn, máy lab, server trong VPC đều có IP riêng. Để ra Internet, chúng đi qua một router làm **NAT**: đổi địa chỉ riêng thành một IP công khai chung. Vì thế từ Internet không ai gọi thẳng vào máy lab của bạn được, còn VPS có IP công khai thì cả thế giới gọi vào được, kể cả kẻ dò mật khẩu.

Hai địa chỉ đặc biệt cần nhớ:

- `127.0.0.1`: chính máy này.
- `0.0.0.0`: tùy ngữ cảnh. Khi một app **nghe** trên `0.0.0.0` nghĩa là "nghe trên mọi card mạng". Trong luật firewall, `0.0.0.0/0` nghĩa là "mọi địa chỉ".

IPv6 (dạng `2001:db8::1`) ra đời vì IPv4 chỉ có khoảng 4 tỷ địa chỉ và đã hết. Nguyên tắc giống hệt; trong output bạn sẽ thấy `::1` (localhost của IPv6) và `[::]` (mọi card, IPv6).

#### Đường đi: route

Máy biết gửi gói tin đi đâu nhờ **bảng định tuyến**:

```bash
ip route
```
```
default via 192.168.64.1 dev enp0s1 proto dhcp src 192.168.64.5 metric 100
192.168.64.0/24 dev enp0s1 proto kernel scope link src 192.168.64.5 metric 100
```

Đọc: địa chỉ trong `192.168.64.0/24` thì gửi thẳng qua `enp0s1`; mọi địa chỉ khác (`default`) gửi cho **gateway** `192.168.64.1` để nó chuyển tiếp. Máy mất dòng `default` là mất Internet.

#### Port, TCP và UDP

Một máy chạy nhiều chương trình mạng cùng lúc. **Port** (số từ 0 đến 65535) cho biết gói tin dành cho chương trình nào. Một kết nối được xác định bằng bốn thứ: IP nguồn, port nguồn, IP đích, port đích.

Các port quen thuộc:

| Port | Dịch vụ |
|---|---|
| 22 | SSH |
| 53 | DNS |
| 80 | HTTP |
| 443 | HTTPS |
| 3306 | MySQL |
| 5432 | PostgreSQL |
| 6379 | Redis |

Port dưới 1024 là port đặc quyền, chỉ root mới mở được (bạn đã gặp lỗi này ở bài 5). Phía client dùng một port ngẫu nhiên lớn (thường 32768 trở lên) cho mỗi kết nối.

Hai giao thức chính ở tầng Transport:

| | TCP | UDP |
|---|---|---|
| Kết nối | Bắt tay trước khi gửi (SYN, SYN-ACK, ACK) | Gửi luôn, không bắt tay |
| Đảm bảo | Tới đủ, đúng thứ tự, mất thì gửi lại | Có thể mất, có thể sai thứ tự |
| Tốc độ | Chậm hơn một chút | Nhanh, nhẹ |
| Dùng cho | HTTP, SSH, database: gần như mọi thứ | DNS, video call, game, đồng bộ giờ (NTP) |

#### Ai đang nghe ở đâu: ss

Lệnh quan trọng nhất của bài:

```bash
sudo ss -tlnp
```
```
State  Recv-Q Send-Q  Local Address:Port  Peer Address:Port Process
LISTEN 0      4096    127.0.0.53%lo:53         0.0.0.0:*     users:(("systemd-resolve",pid=512,fd=15))
LISTEN 0      5           127.0.0.1:8000       0.0.0.0:*     users:(("python3",pid=2410,fd=3))
LISTEN 0      4096          0.0.0.0:22         0.0.0.0:*     users:(("sshd",pid=1288,fd=3),("systemd",pid=1,fd=60))
LISTEN 0      4096             [::]:22            [::]:*     users:(("sshd",pid=1288,fd=4),("systemd",pid=1,fd=61))
```

Các tùy chọn: `-t` TCP, `-l` chỉ socket đang nghe (listen), `-n` hiện số thay vì tên, `-p` hiện process (cần sudo). Thêm `-u` để xem cả UDP. Bỏ `-l` để xem các kết nối đang mở.

Cột **Local Address** trả lời câu hỏi quan trọng nhất:

- SSH nghe trên `0.0.0.0:22` và `[::]:22`: mọi card mạng, IPv4 lẫn IPv6. Ai tới được máy này đều kết nối được tới SSH.
- App todo nghe trên `127.0.0.1:8000`: **chỉ** chính máy lab gọi được.
- DNS resolver nghe trên `127.0.0.53`: một địa chỉ loopback khác, chỉ dùng nội bộ (bài 9).

#### Thử phá: gọi app từ máy thật

Trên **máy thật** (không phải trong máy lab), lấy IP của máy lab rồi gọi app:

```bash
multipass list
curl 192.168.64.5:8000/health
```
```
curl: (7) Failed to connect to 192.168.64.5 port 8000 after 3 ms: Couldn't connect to server
```

Máy lab vẫn chạy, app vẫn chạy, nhưng app chỉ nghe trên `127.0.0.1`, nên gói tin tới card `enp0s1` không gặp ai. Cho app nghe trên mọi card bằng một file override (bài 5):

```bash
sudo systemctl edit todo
```

Thêm vào:

```ini
[Service]
Environment=HOST=0.0.0.0
```

```bash
sudo systemctl restart todo
sudo ss -tlnp | grep 8000
```
```
LISTEN 0      5             0.0.0.0:8000       0.0.0.0:*     users:(("python3",pid=2655,fd=3))
```

Gọi lại từ máy thật: lần này nhận được `{"status": "ok"}`.

Giờ **trả lại như cũ**, vì đó mới là cấu hình đúng: app chỉ nên nghe trên `127.0.0.1`, và Nginx (bài 14) sẽ là cánh cửa duy nhất nhìn ra ngoài. Mỗi port mở ra ngoài là một chỗ có thể bị tấn công.

```bash
sudo systemctl revert todo
sudo systemctl restart todo
```

(<mark>systemctl revert</mark> xóa mọi file override của service.)

#### Đọc thông báo lỗi kết nối

Đây có lẽ là bảng hữu ích nhất của cả bài. Mỗi thông báo lỗi cho biết gói tin đã đi tới đâu:

| Thông báo | Nghĩa là | Thường do |
|---|---|---|
| **Connection refused** | Gói tin tới được máy đích, nhưng không có ai nghe trên port đó, máy đích trả lời "không" ngay | App chưa chạy, chạy sai port, hoặc chỉ nghe trên `127.0.0.1` |
| **Connection timed out** | Gửi đi mà không có hồi âm nào, chờ tới hết giờ | Firewall lặng lẽ vứt gói tin, sai IP, máy đích tắt |
| **No route to host** | Không tìm được đường tới máy đích | Sai mạng, sai route, firewall chủ động từ chối |
| **Could not resolve host** | Chưa đi tới tầng mạng: không đổi được tên ra IP | DNS, bài 9 |

**Refused** là tin tốt một nửa: mạng thông, chỉ cần tìm app. **Timeout** thì hướng nghi ngờ về firewall và địa chỉ.

Thử cả hai từ trong máy lab:

```bash
curl localhost:8001                  # không ai nghe port 8001
curl --max-time 5 10.255.255.1       # một địa chỉ không tồn tại
```
```
curl: (7) Failed to connect to localhost port 8001 after 0 ms: Couldn't connect to server
curl: (28) Connection timed out after 5002 milliseconds
```

Để ý thời gian: refused trả lời gần như ngay lập tức, timeout thì phải chờ.

#### Kiểm tra kết nối

```bash
ping -c 3 1.1.1.1              # máy kia có trả lời không (ICMP, có thể bị firewall chặn)
nc -zv 192.168.64.5 22         # port 22 có mở không, không cần client thật
nc -zv -w 3 example.com 443    # với timeout 3 giây
traceroute 1.1.1.1             # gói tin đi qua những router nào
```

`ping` không trả lời chưa chắc máy kia chết: rất nhiều server và cloud chặn ICMP. Kiểm tra bằng <mark>nc -zv</mark> tới đúng port bạn cần thì đáng tin hơn. <mark>mtr</mark> (<mark>sudo apt install mtr-tiny</mark>) kết hợp ping và traceroute, cho biết mất gói ở đoạn nào trên đường đi.

#### Thực hành

1. Liệt kê mọi port **UDP** đang nghe trên máy lab. Dịch vụ nào đang dùng chúng?
2. Mở hai terminal. Ở terminal thứ nhất chạy <mark>nc -l 9999</mark> (nghe port 9999). Ở terminal thứ hai chạy <mark>nc localhost 9999</mark>, gõ vài dòng. Bạn vừa tạo một kết nối TCP bằng tay. Trong lúc đó, xem kết nối bằng <mark>ss -tn</mark>.
3. Tính xem `10.0.0.0/20` có bao nhiêu địa chỉ, từ đâu tới đâu. Kiểm tra bằng <mark>ipcalc</mark> (<mark>sudo apt install ipcalc</mark>).
4. Gọi <mark>curl -v</mark> tới app và tìm trong output dòng cho biết curl đã kết nối tới IP và port nào.
5. Trên máy thật, chạy <mark>nc -zv</mark> tới port 22 và port 8000 của máy lab. Giải thích kết quả.

#### Tóm tắt

- Bốn tầng: Link, Internet (IP), Transport (TCP/UDP, port), Application (HTTP, DNS...). Debug từ dưới lên.
- IP riêng (`10.`, `172.16-31.`, `192.168.`) không đi ra Internet được nếu không qua NAT. CIDR `/24`, `/16`, `/32`, `/0` mô tả một dải địa chỉ.
- <mark>sudo ss -tlnp</mark> cho biết process nào nghe trên địa chỉ và port nào.
- Nghe trên `127.0.0.1` thì chỉ máy này gọi được, `0.0.0.0` thì ai tới được máy cũng gọi được. App nên nghe `127.0.0.1` sau một reverse proxy.
- Refused: tới nơi nhưng không ai nghe. Timeout: gói tin bị mất dọc đường, nghi firewall.

Bài tiếp theo: **DNS**, cuốn danh bạ của Internet.
