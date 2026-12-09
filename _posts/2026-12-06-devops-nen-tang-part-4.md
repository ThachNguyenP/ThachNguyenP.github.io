---
layout: post
title:  "328. DevOps từ số 0 (Bài 4: Process và tín hiệu)."
date:   2026-12-06 13:03:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [DevOps, Linux]
image: assets/images/post_325/devops-nen-tang.jpg
series: devops-nen-tang
---
File `app.py` nằm trên ổ đĩa chỉ là một **chương trình**. Khi bạn chạy nó, kernel tạo ra một **process**: một bản đang chạy của chương trình, có bộ nhớ riêng, có user riêng, có các file đang mở. Phần lớn công việc vận hành là trả lời những câu hỏi về process: nó có đang chạy không, chạy bằng user nào, ăn bao nhiêu CPU và RAM, dừng nó thế nào cho an toàn.

#### PID và cây process

Mỗi process có một số **PID** (process ID) và một process cha (**PPID**). Process đầu tiên khi máy khởi động là `systemd` với PID 1, mọi process khác đều là con cháu của nó.

```bash
ps -ef --forest | tail -8
```
```
UID          PID    PPID  C STIME TTY          TIME CMD
root         845       1  0 13:02 ?        00:00:00 sshd: /usr/sbin/sshd -D [listener]
root        1290     845  0 13:20 ?        00:00:00  \_ sshd: ubuntu [priv]
ubuntu      1352    1290  0 13:20 ?        00:00:00      \_ sshd: ubuntu@pts/0
ubuntu      1353    1352  0 13:20 pts/0    00:00:00          \_ -bash
ubuntu      1502    1353  0 14:10 pts/0    00:00:00              \_ python3 app.py
ubuntu      1530    1353  0 14:11 pts/0    00:00:00              \_ ps -ef --forest
```

Đọc từ dưới lên: `python3 app.py` là con của `bash`, `bash` là con của phiên SSH. Khi phiên SSH đóng, cả cành bị kéo theo. Đó là lý do đóng terminal thì app chết.

#### Xem process

```bash
ps aux                  # mọi process, kiểu BSD
ps -ef                  # mọi process, kiểu System V (có PPID)
pgrep -a python3        # tìm PID theo tên, -a in cả dòng lệnh
ps -o pid,user,%cpu,%mem,rss,cmd -p 1502   # chỉ những cột cần
```

Các cột của <mark>ps aux</mark> hay nhìn:

| Cột | Ý nghĩa |
|---|---|
| `USER` | Process chạy bằng user nào |
| `PID` | Mã process |
| `%CPU`, `%MEM` | Phần trăm CPU, RAM đang dùng |
| `RSS` | RAM thật đang chiếm, tính bằng KB |
| `STAT` | Trạng thái: `R` đang chạy, `S` đang ngủ chờ việc, `D` chờ ổ đĩa, `Z` zombie, `T` bị tạm dừng |
| `COMMAND` | Dòng lệnh đã chạy |

Để xem **theo thời gian thực**, dùng <mark>top</mark> (có sẵn) hoặc <mark>htop</mark> (đẹp hơn, <mark>sudo apt install htop</mark>):

```
top - 14:12:03 up  1:10,  2 users,  load average: 0.08, 0.03, 0.01
Tasks: 112 total,   1 running, 111 sleeping,   0 stopped,   0 zombie
%Cpu(s):  0.3 us,  0.2 sy,  0.0 ni, 99.5 id,  0.0 wa,  0.0 hi,  0.0 si,  0.0 st
MiB Mem :   1967.4 total,   1210.6 free,    312.5 used,    600.3 buff/cache
```

- **load average**: số process trung bình đang chạy hoặc chờ chạy, trong 1, 5 và 15 phút. So với số CPU: máy 2 CPU có load 2.0 là đang dùng đủ, load 6.0 là có nhiều việc phải xếp hàng. Nhìn ba con số còn biết tải đang tăng hay giảm.
- `wa` (I/O wait) cao nghĩa là CPU rảnh nhưng phải ngồi chờ ổ đĩa.
- Trong top: phím `P` sắp theo CPU, `M` theo RAM, `1` hiện từng CPU, `q` để thoát.

#### Chạy nền và chạy tiền cảnh

```bash
python3 app.py &        # & chạy nền, trả lại dấu nhắc ngay
jobs                    # các job của shell này
fg %1                   # đưa job 1 lên tiền cảnh
# đang chạy tiền cảnh, bấm Ctrl+Z để tạm dừng
bg %1                   # cho job đang dừng chạy tiếp ở nền
```

Process chạy nền vẫn là con của shell: đóng terminal là nó nhận tín hiệu `SIGHUP` và chết. <mark>nohup lệnh &</mark> giúp nó bỏ qua tín hiệu này nên sống tiếp sau khi bạn thoát. Nhưng đó chỉ là cách chữa cháy: không tự khởi động khi reboot, không tự chạy lại khi crash, log đổ vào file `nohup.out` không ai quản. Bài 5 sẽ dùng systemd để làm việc này đúng cách.

Nếu chỉ cần một phiên làm việc không bị đứt khi mất kết nối (ví dụ đang chạy một lệnh migrate dài), dùng **tmux**: <mark>tmux new -s work</mark>, mất kết nối thì SSH lại và <mark>tmux attach -t work</mark>.

#### Tín hiệu

Bạn không "tắt" một process trực tiếp. Bạn gửi cho nó một **tín hiệu** (signal), và process (hoặc kernel) quyết định làm gì. Lệnh để gửi tín hiệu có cái tên gây hiểu nhầm là <mark>kill</mark>:

```bash
kill 1502             # gửi SIGTERM (mặc định)
kill -TERM 1502       # giống hệt dòng trên
kill -9 1502          # gửi SIGKILL
pkill -f "app.py"     # gửi SIGTERM cho mọi process có dòng lệnh khớp chữ "app.py"
```

| Tín hiệu | Số | Ai gửi | Ý nghĩa |
|---|---|---|---|
| `SIGINT` | 2 | Bấm Ctrl+C | "Dừng lại", app có thể bắt và dọn dẹp |
| `SIGTERM` | 15 | <mark>kill</mark>, systemd, Docker, Kubernetes khi dừng app | "Hãy thoát một cách tử tế" |
| `SIGKILL` | 9 | <mark>kill -9</mark>, kernel khi hết RAM | Giết ngay, **app không bắt được**, không kịp dọn dẹp |
| `SIGHUP` | 1 | Đóng terminal | Ban đầu là "mất kết nối". Nhiều daemon dùng nó để nghĩa "đọc lại cấu hình" |
| `SIGTSTP` | 20 | Bấm Ctrl+Z | Tạm dừng |

Quy tắc khi dừng một app: **luôn gửi SIGTERM trước**, chờ vài giây, chỉ dùng `-9` khi nó không chịu thoát. SIGTERM cho app cơ hội làm xong request đang xử lý, ghi nốt dữ liệu, đóng kết nối database. SIGKILL cắt ngang mọi thứ, có thể để lại file ghi dở. App todo ghi dữ liệu ra file tạm rồi mới đổi tên (`os.replace`) chính là để không bao giờ để lại một file `todos.json` hỏng giữa chừng.

Docker, Kubernetes và systemd đều dừng app theo đúng trình tự đó: gửi SIGTERM, chờ một khoảng (Docker mặc định 10 giây, Kubernetes 30 giây), hết giờ thì SIGKILL. App không xử lý SIGTERM sẽ khiến mỗi lần deploy chậm thêm chừng đó giây.

Thử viết một script biết xử lý SIGTERM:

```bash
cat > ~/worker.sh <<'EOF'
#!/usr/bin/env bash
cleanup() {
  echo "nhận SIGTERM, ghi nốt dữ liệu rồi thoát"
  exit 0
}
trap cleanup TERM
echo "worker chạy với PID $$"
while true; do
  echo "đang làm việc... $(date +%T)"
  sleep 2
done
EOF
chmod +x ~/worker.sh
~/worker.sh
```

Ở terminal khác: <mark>pkill -f worker.sh</mark>. Worker in ra dòng "nhận SIGTERM..." rồi thoát. Thử lại với <mark>pkill -9 -f worker.sh</mark>: nó biến mất ngay, không kịp nói gì. (Bash chỉ chạy `trap` sau khi lệnh `sleep` đang chạy kết thúc, nên có thể phải chờ tới 2 giây.)

#### Exit code

Mỗi process khi kết thúc trả về một **exit code**: `0` là thành công, khác `0` là có lỗi. Biến `$?` chứa exit code của lệnh vừa chạy:

```bash
ls /etc > /dev/null; echo $?      # 0
ls /khong-co; echo $?             # 2
```

Khi process bị một tín hiệu giết, exit code là **128 + số tín hiệu**. Nhớ ba con số này, bạn sẽ gặp lại chúng trong log của Docker và Kubernetes:

| Exit code | Nghĩa là |
|---|---|
| 130 | 128 + 2: bị Ctrl+C |
| 137 | 128 + 9: bị SIGKILL, thường là do **hết RAM** (OOM killer) hoặc dừng quá lâu nên bị giết |
| 143 | 128 + 15: bị SIGTERM, dừng bình thường |

Script dùng exit code để quyết định đi tiếp hay dừng: <mark>cmd1 && cmd2</mark> chỉ chạy `cmd2` khi `cmd1` thành công, <mark>cmd1 || cmd2</mark> chạy `cmd2` khi `cmd1` thất bại.

#### Soi vào một process qua /proc

Mỗi process có một thư mục `/proc/<PID>` do kernel tạo ra, chứa mọi thông tin về nó. Đây là công cụ debug rất mạnh khi bạn không biết một app được chạy thế nào:

```bash
PID=$(pgrep -f "app.py")
cat /proc/$PID/cmdline | tr '\0' ' '; echo     # dòng lệnh đầy đủ
sudo cat /proc/$PID/environ | tr '\0' '\n'     # biến môi trường thật sự của process
sudo ls -l /proc/$PID/cwd                      # thư mục làm việc
sudo ls -l /proc/$PID/fd                       # các file và socket đang mở
```

Câu hỏi "app có thật sự nhận được biến `DATA_FILE` không?" được trả lời chắc chắn bằng `environ`, không cần đoán. Lệnh <mark>sudo lsof -p $PID</mark> cho cùng thông tin về file đang mở nhưng dễ đọc hơn.

#### Áp dụng cho app todo

Chạy app nền bằng user `todo` như bài 3, rồi tìm và dừng nó đúng cách:

```bash
sudo -u todo DATA_FILE=/var/lib/todo/todos.json python3 /opt/todo/app.py &
pgrep -a -u todo
```
```
2104 python3 /opt/todo/app.py
```

(PID `2104` là của process python3. Process `sudo` đứng giữa có PID khác.)

```bash
sudo cat /proc/2104/environ | tr '\0' '\n' | grep DATA_FILE
```
```
DATA_FILE=/var/lib/todo/todos.json
```

Dừng app:

```bash
sudo kill 2104
```
```
[1]+  Terminated              sudo -u todo DATA_FILE=/var/lib/todo/todos.json python3 /opt/todo/app.py
```

Để ý phải dùng `sudo`: user `ubuntu` không được gửi tín hiệu cho process của user khác.

#### Thử phá

Chạy app, rồi chạy thêm **một bản nữa** ở terminal khác:

```bash
cd ~/todo && python3 app.py
```
```
OSError: [Errno 98] Address already in use
```

Hai process không thể cùng nghe trên một port. Lỗi này cực kỳ phổ biến: app cũ chưa tắt hẳn, hoặc một service khác đã chiếm port. Tìm thủ phạm:

```bash
sudo ss -ltnp 'sport = :8000'
```
```
State   Recv-Q  Send-Q   Local Address:Port   Peer Address:Port  Process
LISTEN  0       5            127.0.0.1:8000        0.0.0.0:*      users:(("python3",pid=2231,fd=3))
```

Có PID rồi thì bạn biết phải làm gì. Bài 8 sẽ giải thích kỹ lệnh <mark>ss</mark>.

#### Thực hành

1. Mở <mark>htop</mark>, sắp xếp theo RAM. Process nào dùng nhiều RAM nhất trên máy lab?
2. Chạy <mark>sleep 1000 &</mark> ba lần. Dùng <mark>jobs</mark>, <mark>fg</mark>, Ctrl+Z, <mark>bg</mark> để điều khiển chúng. Sau đó dừng cả ba bằng một lệnh.
3. Chạy app bằng <mark>nohup python3 app.py &</mark>, thoát khỏi máy lab, vào lại. App còn chạy không? Log nằm ở đâu?
4. Chạy <mark>python3 app.py</mark>, bấm Ctrl+C, rồi <mark>echo $?</mark>. Chạy lại, dùng <mark>kill</mark> từ terminal khác, rồi xem `$?`. Hai con số có khớp bảng ở trên không?
5. Dùng `/proc` để tìm xem process `sshd` đang mở những file nào.

#### Tóm tắt

- Process là một bản đang chạy của chương trình, có PID, có cha, có user.
- <mark>ps</mark>, <mark>pgrep</mark>, <mark>top</mark>/<mark>htop</mark> để xem. Load average so với số CPU.
- Dừng app bằng SIGTERM trước, SIGKILL (`-9`) là phương án cuối.
- Exit code 0 là thành công. 137 thường là bị giết vì hết RAM, 143 là dừng bình thường.
- `/proc/<PID>` cho biết dòng lệnh, biến môi trường, file đang mở của một process.
- Chạy nền bằng `&` hay `nohup` không đủ cho production.

Bài tiếp theo: **systemd**, biến app todo thành một service thật sự.
