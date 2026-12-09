---
layout: post
title:  "326. DevOps từ số 0 (Bài 2: Shell và hệ thống file)."
date:   2026-12-06 13:01:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [DevOps, Linux]
image: assets/images/post_325/devops-nen-tang.jpg
series: devops-nen-tang
---
Trên server không có chuột, không có cửa sổ. Mọi việc bạn làm đều qua **shell**: một chương trình đọc lệnh bạn gõ, chạy nó, in kết quả ra. Bài này đi qua những lệnh bạn sẽ gõ hàng trăm lần mỗi ngày, và cách Linux sắp xếp file trên ổ đĩa.

#### Terminal, shell và lệnh

- **Terminal** là cửa sổ hiển thị chữ (Terminal.app, iTerm, Windows Terminal...).
- **Shell** là chương trình chạy bên trong terminal, đọc lệnh và thực thi. Ubuntu dùng **bash**, macOS mặc định dùng **zsh**, hai cái gần giống nhau cho các lệnh cơ bản.
- Khi SSH vào server, terminal vẫn ở máy bạn, nhưng shell chạy trên server.

Một lệnh có dạng:

```
lệnh  [tùy chọn]  [đối số]
ls    -l -a       /etc
```

Các tùy chọn ngắn gộp được: <mark>ls -l -a</mark> giống <mark>ls -la</mark>. Nhiều tùy chọn có cả dạng dài dễ đọc hơn: <mark>ls --all</mark>. Khi viết script, nên dùng dạng dài để người sau đọc hiểu.

#### Cây thư mục của Linux

Linux không có ổ `C:`, `D:`. Mọi thứ nằm trong **một cây duy nhất** bắt đầu từ thư mục gốc `/`. Ổ đĩa khác, USB, thậm chí ổ mạng đều được "gắn" (mount) vào một nhánh nào đó của cây này.

![Cây thư mục Linux và những thư mục quan trọng với người vận hành]({{ site.baseurl }}/assets/images/post_326/cay-thu-muc.svg)

| Thư mục | Chứa gì | Khi nào bạn vào đây |
|---|---|---|
| `/etc` | File cấu hình của hệ thống và phần mềm | Sửa cấu hình Nginx, SSH, systemd... |
| `/var/log` | Log | Khi có lỗi |
| `/var/lib` | Dữ liệu của các service (database, Docker...) | Khi ổ đĩa đầy |
| `/home/<user>` | Thư mục nhà của từng user | File cá nhân, cấu hình SSH |
| `/root` | Thư mục nhà của user `root` | Hiếm khi |
| `/opt` | Phần mềm cài thêm bằng tay | Đặt app của bạn |
| `/usr/bin`, `/usr/local/bin` | Các chương trình | Tìm xem một lệnh nằm đâu |
| `/tmp` | File tạm, bị xóa khi khởi động lại | File nháp |
| `/proc`, `/sys` | File "ảo" do kernel tạo ra, mô tả trạng thái hệ thống | Xem thông tin process, CPU, RAM |
| `/dev` | Thiết bị: ổ đĩa, terminal, `/dev/null`... | Làm việc với ổ đĩa |

Nhớ được `/etc` (cấu hình) và `/var/log` (log) là đã giải quyết được một nửa số lần debug.

#### Đi lại trong cây thư mục

```bash
pwd                 # đang đứng ở đâu (print working directory)
ls                  # liệt kê thư mục hiện tại
ls -la /etc         # liệt kê chi tiết, kể cả file ẩn
cd /var/log         # đi tới /var/log
cd ..               # lên thư mục cha
cd                  # về thư mục nhà
cd -                # quay lại thư mục vừa đứng trước đó
```

Ví dụ output của <mark>ls -la</mark>:

```
$ ls -la ~
total 32
drwxr-x--- 5 ubuntu ubuntu 4096 Dec  6 13:20 .
drwxr-xr-x 3 root   root   4096 Dec  6 13:02 ..
-rw-r--r-- 1 ubuntu ubuntu  220 Mar 31  2024 .bash_logout
-rw-r--r-- 1 ubuntu ubuntu 3771 Mar 31  2024 .bashrc
drwx------ 2 ubuntu ubuntu 4096 Dec  6 13:02 .ssh
drwxrwxr-x 2 ubuntu ubuntu 4096 Dec  6 13:20 todo
```

- Tên bắt đầu bằng dấu chấm là **file ẩn**, <mark>ls</mark> thường không hiện, phải thêm `-a`. Phần lớn file cấu hình cá nhân là file ẩn (`.bashrc`, `.ssh`).
- `.` là thư mục hiện tại, `..` là thư mục cha.
- Ký tự đầu dòng: `d` là thư mục, `-` là file thường, `l` là symlink. Phần `rwx...` là quyền, bài 3 sẽ giải thích.

Hai kiểu đường dẫn:

- **Tuyệt đối**: bắt đầu bằng `/`, ví dụ `/etc/nginx/nginx.conf`. Đứng ở đâu cũng trỏ đúng một chỗ.
- **Tương đối**: tính từ thư mục hiện tại, ví dụ `todo/app.py`, `../log`. `~` là viết tắt của thư mục nhà, `~/todo` là `/home/ubuntu/todo`.

Trong script và file cấu hình, **luôn dùng đường dẫn tuyệt đối**. Script chạy bởi cron hay systemd không đứng ở thư mục bạn nghĩ.

#### Làm việc với file

```bash
mkdir -p ~/lab/a/b       # tạo thư mục, -p tạo luôn các cấp cha, không báo lỗi nếu đã có
touch ~/lab/note.txt     # tạo file rỗng (hoặc cập nhật giờ sửa)
cp note.txt note.bak     # copy file
cp -r a a-copy           # copy cả thư mục (-r: recursive)
mv note.bak old.txt      # đổi tên, hoặc di chuyển
rm old.txt               # xóa file
rm -r a-copy             # xóa cả thư mục
```

> **<mark>rm</mark> không có thùng rác.** Xóa là mất. Trước khi chạy <mark>rm -rf</mark> với một biến hoặc ký tự đại diện, chạy <mark>ls</mark> với đúng đường dẫn đó trước để xem nó sẽ xóa gì. Một lệnh kinh điển: <mark>rm -rf $DIR/</mark> khi biến `DIR` rỗng sẽ thành <mark>rm -rf /</mark>.

Xem nội dung file:

```bash
cat /etc/os-release      # in cả file ra (file ngắn)
less /var/log/syslog     # xem file dài: phím mũi tên để cuộn, /từ khóa để tìm, q để thoát
head -n 20 file          # 20 dòng đầu
tail -n 20 file          # 20 dòng cuối
tail -f /var/log/syslog  # bám theo file, in thêm dòng mới khi có (Ctrl+C để thoát)
```

Sửa file trên server: dùng <mark>nano</mark> (dễ, các phím tắt hiện ở cuối màn hình: Ctrl+O lưu, Ctrl+X thoát) hoặc <mark>vim</mark> (mạnh nhưng phải học). Người mới cứ dùng nano, nhưng nên học tối thiểu cách mở, sửa, lưu, thoát vim (`i` để gõ, `Esc` rồi `:wq` để lưu và thoát, `:q!` để thoát không lưu), vì có những máy chỉ có vim.

#### Tìm kiếm

```bash
which python3                     # chương trình python3 nằm ở đâu
find /etc -name "*.conf"          # tìm file theo tên
find /var/log -size +10M          # file lớn hơn 10 MB
find ~ -mtime -1                  # file sửa trong vòng 1 ngày
grep -r "PasswordAuthentication" /etc/ssh   # tìm chữ bên trong file
```

<mark>find</mark> tìm theo **thuộc tính của file** (tên, kích thước, thời gian). <mark>grep</mark> tìm theo **nội dung**. Bài 6 sẽ dùng grep nhiều hơn.

Ký tự đại diện (wildcard) được shell mở rộng trước khi chạy lệnh:

```bash
ls /etc/*.conf          # * khớp mọi chuỗi
ls /var/log/syslog*     # syslog, syslog.1, syslog.2.gz...
mkdir -p proj/{src,test,docs}   # {} sinh ra nhiều tên: proj/src proj/test proj/docs
```

#### Chuyển hướng và pipe

Đây là ý tưởng quan trọng nhất của dòng lệnh Linux. Mỗi chương trình có ba "ống":

- **stdin** (0): đầu vào, mặc định là bàn phím.
- **stdout** (1): đầu ra bình thường, mặc định là màn hình.
- **stderr** (2): đầu ra lỗi, mặc định cũng là màn hình.

Bạn có thể nối các ống đó vào file hoặc vào chương trình khác:

```bash
ls /etc > list.txt          # ghi stdout vào file (ghi đè)
ls /var >> list.txt         # ghi thêm vào cuối file
ls /khong-co 2> err.txt     # ghi stderr vào file
cmd > out.log 2>&1          # cả stdout và stderr vào một file
cmd > /dev/null 2>&1        # vứt hết output đi
```

`/dev/null` là "lỗ đen": ghi gì vào cũng biến mất.

**Pipe** `|` nối stdout của lệnh trước vào stdin của lệnh sau. Ghép những lệnh nhỏ, mỗi lệnh làm một việc, thành một dây chuyền:

```bash
ls /etc | wc -l                         # có bao nhiêu file trong /etc
ls -l /usr/bin | sort -k5 -n | tail -5  # 5 chương trình nặng nhất
history | grep ssh                      # tìm lại các lệnh ssh đã gõ
```

**Heredoc** là cách đưa nhiều dòng chữ vào stdin của một lệnh. Đây chính là thứ bài 1 dùng để tạo `app.py`:

```bash
cat > hello.txt <<'EOF'
dòng 1
dòng 2: $HOME không bị thay thế vì EOF nằm trong nháy đơn
EOF
```

`cat` đọc stdin (là mấy dòng giữa hai chữ `EOF`), `>` ghi ra file. Đặt `'EOF'` trong nháy đơn để shell không thay biến bên trong, rất quan trọng khi nội dung là code.

#### Biến môi trường và PATH

```bash
echo $HOME          # /home/ubuntu
echo $USER          # ubuntu
env                 # liệt kê mọi biến môi trường
export GREETING=xin-chao   # đặt biến, các chương trình con được thừa hưởng
```

Biến quan trọng nhất là **PATH**: danh sách thư mục mà shell tìm chương trình khi bạn gõ tên lệnh.

```bash
echo $PATH
```
```
/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/usr/games:/usr/local/games:/snap/bin
```

Gõ `python3`, shell đi lần lượt qua từng thư mục, gặp `/usr/bin/python3` thì chạy. Lỗi `command not found` nghĩa là không thư mục nào trong PATH có chương trình đó: hoặc chưa cài, hoặc cài ở chỗ nằm ngoài PATH. Muốn chạy một file không nằm trong PATH, gõ đường dẫn tới nó: `./script.sh`.

App todo đọc cấu hình từ biến môi trường. Thử chạy nó ở port khác mà không sửa code:

```bash
cd ~/todo
PORT=9000 python3 app.py
```
```
todo app listening on 127.0.0.1:9000, data file: todos.json
```

Cú pháp `TÊN=giá-trị lệnh` đặt biến chỉ cho riêng lệnh đó. Cách cấu hình app bằng biến môi trường này sẽ gặp lại ở systemd, Docker, Kubernetes.

#### Phím tắt giúp gõ nhanh gấp đôi

| Phím | Tác dụng |
|---|---|
| Tab | Tự hoàn thành tên lệnh, tên file. Bấm hai lần để xem các lựa chọn |
| Mũi tên lên / xuống | Lệnh trước / sau |
| Ctrl+R | Tìm trong lịch sử lệnh, gõ vài chữ là ra |
| Ctrl+A / Ctrl+E | Về đầu / cuối dòng |
| Ctrl+W | Xóa một từ phía trước |
| Ctrl+C | Hủy lệnh đang chạy |
| Ctrl+L | Xóa màn hình |
| `!!` | Lệnh vừa gõ. Hay dùng: <mark>sudo !!</mark> khi quên sudo |

Dùng Tab liên tục. Nó không chỉ nhanh mà còn chống gõ sai: nếu Tab không hoàn thành được, nghĩa là đường dẫn bạn đang gõ không tồn tại.

#### Thực hành

1. In ra phiên bản Ubuntu: đọc file `/etc/os-release`.
2. Đếm xem `/etc` có bao nhiêu file `.conf` (gợi ý: <mark>find</mark> + <mark>wc -l</mark>).
3. Tìm 5 file lớn nhất trong `/var/log` (gợi ý: <mark>ls -lS</mark> hoặc <mark>du -a /var/log | sort -n</mark>, cần `sudo`).
4. Chạy app todo ở port 9000, ghi toàn bộ log vào `~/todo/app.log` thay vì màn hình. Mở terminal khác, <mark>tail -f</mark> file log đó, rồi gọi curl để thấy dòng log hiện ra.
5. **Thử phá:** gõ một lệnh không tồn tại, ví dụ `pyhton3`. Đọc thông báo lỗi. Sau đó tạm làm hỏng PATH bằng <mark>export PATH=/tmp</mark> rồi gõ <mark>ls</mark>. Chuyện gì xảy ra? Sửa lại thế nào? (Gợi ý: gọi bằng đường dẫn đầy đủ <mark>/usr/bin/ls</mark> vẫn chạy, và mở một shell mới thì PATH trở lại bình thường.)

#### Tóm tắt

- Linux có một cây thư mục duy nhất. `/etc` chứa cấu hình, `/var/log` chứa log, `/var/lib` chứa dữ liệu.
- Dùng đường dẫn tuyệt đối trong script và cấu hình.
- <mark>rm</mark> không có thùng rác, kiểm tra bằng <mark>ls</mark> trước khi xóa hàng loạt.
- stdout, stderr, chuyển hướng `>` và pipe `|` là cách ghép các lệnh nhỏ thành công cụ mạnh.
- PATH quyết định gõ tên lệnh thì chạy chương trình nào. App đọc cấu hình từ biến môi trường.

Bài tiếp theo: **User, group và phân quyền**, vì sao không nên chạy mọi thứ bằng root.
