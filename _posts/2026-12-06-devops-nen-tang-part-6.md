---
layout: post
title:  "330. DevOps từ số 0 (Bài 6: Log và xử lý văn bản)."
date:   2026-12-06 13:05:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [DevOps, Linux]
image: assets/images/post_325/devops-nen-tang.jpg
series: devops-nen-tang
---
Khi có sự cố, log là nhân chứng đầu tiên. Bài này trả lời hai câu hỏi: **log nằm ở đâu**, và **làm sao tìm ra vài dòng quan trọng giữa hàng trăm nghìn dòng**. Phần thứ hai dùng bộ công cụ xử lý văn bản kinh điển của Linux: grep, awk, sort, uniq. Học một lần, dùng cả đời, với mọi loại file text chứ không riêng gì log.

#### Log nằm ở đâu

Trên Ubuntu 24.04 có hai nơi chính:

1. **journald**, phần thu log của systemd. Mọi thứ một service in ra stdout và stderr đều được journald giữ lại, kèm thời gian, tên service, PID. App todo không ghi file log nào, nó chỉ `print`, và journald lo phần còn lại. Đây là cách làm được khuyến khích cho app hiện đại: **app ghi log ra stdout, hạ tầng lo việc thu gom**. Docker và Kubernetes cũng làm y như vậy.
2. **Thư mục `/var/log`**, nơi các phần mềm truyền thống tự ghi file:

| File | Nội dung |
|---|---|
| `/var/log/syslog` | Log chung của hệ thống |
| `/var/log/auth.log` | Đăng nhập, SSH, sudo: ai vào máy, ai dùng quyền root |
| `/var/log/kern.log` | Log của kernel: lỗi phần cứng, OOM killer |
| `/var/log/nginx/access.log`, `error.log` | Mọi request tới Nginx, và lỗi của Nginx (bài 14) |
| `/var/log/apt/history.log` | Lịch sử cài, gỡ gói |

Đọc phần lớn các file này cần `sudo`, hoặc user thuộc group `adm`.

#### journalctl

```bash
journalctl -u todo                    # log của service todo
journalctl -u todo -f                 # bám theo, như tail -f
journalctl -u todo -n 50              # 50 dòng cuối
journalctl -u todo --since "10 min ago"
journalctl -u todo --since "2026-12-06 14:00" --until "2026-12-06 14:30"
journalctl -u todo -o cat             # chỉ nội dung, bỏ phần ngày giờ và tên máy
journalctl -p err -b                  # mọi log mức lỗi trở lên, từ lần khởi động này
journalctl -b -1                      # log của lần khởi động trước (khi máy vừa tự reboot)
journalctl -k                         # log của kernel
journalctl --disk-usage               # journal đang chiếm bao nhiêu ổ đĩa
```

Mỗi dòng log của journald có dạng:

```
Dec 06 14:50:02 lab python3[2410]: 127.0.0.1 "GET /todos HTTP/1.1" 200 -
└── thời gian ─┘ └máy┘ └process[PID]┘ └──────── nội dung app in ra ────────┘
```

Khi một service lỗi, thói quen tốt là chạy hai lệnh này trước tiên:

```bash
systemctl status todo
journalctl -u todo -n 100 --no-pager
```

#### Log xoay vòng

Log ghi mãi thì sẽ đầy ổ đĩa. Với file trong `/var/log`, chương trình **logrotate** chạy mỗi ngày, đổi tên file cũ và nén lại:

```bash
ls /var/log/syslog*
```
```
/var/log/syslog  /var/log/syslog.1  /var/log/syslog.2.gz  /var/log/syslog.3.gz
```

`syslog` là file đang ghi, `.1` là hôm qua, `.2.gz` là hôm kia đã nén... Cấu hình nằm trong `/etc/logrotate.d/`. Đọc file đã nén không cần giải nén: dùng <mark>zcat</mark>, <mark>zgrep</mark>, <mark>zless</mark>.

journald tự giới hạn dung lượng (mặc định tối đa 10% ổ đĩa, không quá 4 GB). Muốn dọn bớt ngay: <mark>sudo journalctl --vacuum-time=7d</mark> hoặc <mark>--vacuum-size=500M</mark>.

#### Tạo dữ liệu để luyện tập

Bắn một ít request vào app, có cả request lỗi:

```bash
for i in $(seq 1 50); do curl -s -o /dev/null localhost:8000/todos; done
for i in $(seq 1 12); do curl -s -o /dev/null localhost:8000/khong-co; done
for i in $(seq 1 5);  do curl -s -o /dev/null -X POST localhost:8000/todos -d 'sai'; done
for i in $(seq 1 3);  do curl -s -o /dev/null -X POST localhost:8000/todos -d '{"title": "việc số '$i'"}'; done
```

Lưu log vào một file để thực hành:

```bash
journalctl -u todo -o cat --since "15 min ago" > ~/todo.log
head -3 ~/todo.log
```
```
127.0.0.1 "GET /todos HTTP/1.1" 200 -
127.0.0.1 "GET /todos HTTP/1.1" 200 -
127.0.0.1 "GET /todos HTTP/1.1" 200 -
```

#### grep: lọc dòng

```bash
grep "404" ~/todo.log              # dòng có chứa 404
grep -c "404" ~/todo.log           # đếm số dòng khớp
grep -v "GET" ~/todo.log           # dòng KHÔNG chứa GET
grep -i "error" file               # không phân biệt hoa thường
grep -E '" (4|5)[0-9]{2} ' ~/todo.log   # biểu thức chính quy: mã 4xx hoặc 5xx
grep -n "POST" ~/todo.log          # in kèm số dòng
grep -C 3 "Traceback" file         # in kèm 3 dòng trước và sau, để thấy ngữ cảnh lỗi
grep -o -E '[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+' file   # chỉ in phần khớp, ở đây là địa chỉ IP
grep -r "listen" /etc/nginx/       # tìm trong cả thư mục
```

`-C 3` (hoặc `-A` chỉ phía sau, `-B` chỉ phía trước) rất quý với log Python, Java: dòng chứa chữ "Error" thường nằm cuối, phía trên mới là stack trace cho biết lỗi xảy ra ở đâu.

#### awk: tách cột

<mark>awk</mark> chia mỗi dòng thành các cột theo khoảng trắng: `$1` là cột đầu, `$2` là cột thứ hai, `$NF` là cột cuối, `$(NF-1)` là cột áp chót.

Với dòng `127.0.0.1 "GET /todos HTTP/1.1" 200 -`:

| `$1` | `$2` | `$3` | `$4` | `$5` | `$6` |
|---|---|---|---|---|---|
| `127.0.0.1` | `"GET` | `/todos` | `HTTP/1.1"` | `200` | `-` |

```bash
awk '{print $5}' ~/todo.log                  # chỉ in mã trạng thái
awk '{print $2, $3}' ~/todo.log              # method và đường dẫn
awk '$5 >= 400' ~/todo.log                   # chỉ những dòng có mã >= 400
awk '$5 >= 400 {n++} END {print n}' ~/todo.log   # đếm số request lỗi
```

Với file phân tách bằng ký tự khác, dùng `-F`: <mark>awk -F: '{print $1, $7}' /etc/passwd</mark> in tên user và shell. Lệnh <mark>cut -d: -f1 /etc/passwd</mark> cũng làm được việc tương tự cho trường hợp đơn giản.

#### sort và uniq: đếm

Công thức "đếm xem mỗi giá trị xuất hiện bao nhiêu lần" là dây chuyền bạn sẽ gõ nhiều nhất trong đời làm vận hành:

```bash
awk '{print $5}' ~/todo.log | sort | uniq -c | sort -rn
```
```
     50 200
     12 404
      5 400
      3 201
```

Đọc từng khâu:

1. `awk '{print $5}'`: lấy cột mã trạng thái.
2. `sort`: xếp cho các giá trị giống nhau nằm cạnh nhau (bắt buộc, vì <mark>uniq</mark> chỉ gộp các dòng liền kề).
3. `uniq -c`: gộp dòng giống nhau, đếm số lần.
4. `sort -rn`: xếp theo số (`-n`), giảm dần (`-r`).

Thêm `| head -10` để lấy top 10. Đổi `$5` thành `$3` để biết đường dẫn nào bị gọi nhiều nhất, thành `$1` để biết IP nào gọi nhiều nhất. Với access log của Nginx trên một server thật, công thức này tìm ra IP đang spam hay trang đang lỗi chỉ trong vài giây.

#### sed và vài lệnh nhỏ khác

```bash
sed 's/127.0.0.1/localhost/' ~/todo.log      # thay chữ, in ra màn hình (không sửa file)
sed -i 's/^PORT=.*/PORT=8001/' config.env    # -i: sửa thẳng vào file
sed -n '10,20p' file                         # chỉ in dòng 10 tới 20
wc -l file                                   # đếm dòng
tr 'a-z' 'A-Z' < file                        # đổi chữ thường thành chữ hoa
cmd | tee out.txt                            # vừa in ra màn hình vừa ghi file
```

<mark>sed -i</mark> rất hay dùng trong script để sửa một dòng cấu hình. Trước khi dùng `-i`, chạy không có `-i` để xem kết quả.

#### Log có cấu trúc

Log dạng câu chữ dễ đọc với người nhưng khó với máy: chỉ cần đổi format một chút là dây chuyền awk ở trên hỏng. Nhiều hệ thống ghi log dạng **JSON**, mỗi dòng một object:

```json
{"time": "2026-12-06T14:50:02+07:00", "level": "error", "path": "/todos", "status": 500, "msg": "cannot save"}
```

Công cụ để xử lý là <mark>jq</mark> (<mark>sudo apt install jq</mark>):

```bash
jq -r 'select(.status >= 500) | .path' app.log
```

Khi bạn tới giai đoạn observability, các hệ thống như Loki, Elasticsearch sẽ thu log JSON từ hàng trăm server về một chỗ. Nhưng trên một server lẻ, khi mọi thứ khác đều hỏng, grep và awk vẫn luôn có sẵn.

#### Áp dụng: ai đang gõ cửa SSH

Server có IP công khai bị dò mật khẩu SSH liên tục. Trên VPS ở bài 15, bạn sẽ thấy hàng nghìn dòng như sau trong `/var/log/auth.log`:

```
2026-12-06T03:12:45.118204+00:00 vps sshd[10233]: Invalid user admin from 203.0.113.50 port 51234
2026-12-06T03:12:47.502918+00:00 vps sshd[10235]: Failed password for root from 198.51.100.7 port 40022 ssh2
```

(Từ Ubuntu 24.04, các file trong `/var/log` ghi thời gian theo dạng ISO 8601 như trên, thay cho kiểu `Dec 06 03:12:45` cũ.)

Tìm 10 IP dò nhiều nhất:

```bash
sudo grep -E "Failed password|Invalid user" /var/log/auth.log \
  | grep -oE 'from [0-9.]+' | awk '{print $2}' \
  | sort | uniq -c | sort -rn | head -10
```

Và những user name mà kẻ tấn công hay thử:

```bash
sudo grep -oE "Invalid user [^ ]+" /var/log/auth.log | awk '{print $3}' | sort | uniq -c | sort -rn | head
```

Bài 12 sẽ dùng chính những dòng log này để tự động chặn các IP đó.

#### Thực hành

1. Bao nhiêu phần trăm request trong `~/todo.log` bị lỗi (mã từ 400 trở lên)? Viết bằng một lệnh awk.
2. Liệt kê các cặp method + đường dẫn và số lần gọi, xếp giảm dần.
3. Dùng <mark>journalctl -u todo</mark> tìm lần gần nhất service bị restart (gợi ý: grep chữ `Started` hoặc `Scheduled restart`).
4. Tìm trong `/var/log/apt/history.log` những gói đã được cài trên máy lab.
5. Dùng <mark>sudo journalctl -u ssh --since today</mark> để xem hôm nay ai đã đăng nhập vào máy lab.

#### Tóm tắt

- App ghi log ra stdout, journald giữ lại. Đọc bằng <mark>journalctl -u tên -f</mark>.
- File log truyền thống nằm ở `/var/log`, được logrotate xoay vòng và nén. Đọc file nén bằng zcat, zgrep.
- grep lọc dòng, awk tách cột, `sort | uniq -c | sort -rn` để đếm. Ba thứ đó giải quyết phần lớn câu hỏi về log.
- `grep -C` để thấy ngữ cảnh quanh một lỗi. <mark>sed -i</mark> để sửa file trong script.
- Log JSON dễ xử lý bằng máy hơn, dùng jq.

Bài tiếp theo: **Gói phần mềm, ổ đĩa và RAM**, và chuyện gì xảy ra khi chúng hết.
