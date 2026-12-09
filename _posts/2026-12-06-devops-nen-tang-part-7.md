---
layout: post
title:  "331. DevOps từ số 0 (Bài 7: Gói phần mềm, ổ đĩa và RAM)."
date:   2026-12-06 13:06:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [DevOps, Linux]
image: assets/images/post_325/devops-nen-tang.jpg
series: devops-nen-tang
---
Bài này gom ba thứ có chung một đặc điểm: bình thường không ai để ý, đến lúc có chuyện thì cả hệ thống dừng. Một bản cập nhật gói làm hỏng service. Ổ đĩa đầy lúc 3 giờ sáng khiến database không ghi được. App ăn hết RAM và bị kernel giết mà không để lại một dòng log nào của chính nó.

#### Cài phần mềm bằng apt

Ubuntu cài phần mềm từ các **kho gói** (repository) do Canonical và cộng đồng duy trì. Công cụ là <mark>apt</mark>:

```bash
sudo apt update                 # tải danh sách gói mới nhất từ kho (không cài gì)
sudo apt upgrade                # nâng cấp các gói đã cài lên bản mới
sudo apt install nginx htop jq  # cài gói
sudo apt remove nginx           # gỡ, giữ lại file cấu hình
sudo apt purge nginx            # gỡ cả file cấu hình
sudo apt autoremove             # gỡ các gói phụ thuộc không còn ai cần
apt search redis                # tìm gói
apt show nginx                  # thông tin một gói: phiên bản, mô tả, phụ thuộc
apt list --installed | grep nginx
```

Hai điểm người mới hay nhầm:

- <mark>apt update</mark> chỉ cập nhật **danh sách**, không cập nhật phần mềm. Luôn chạy nó trước <mark>install</mark>, nhất là trên máy mới, không thì apt có thể báo không tìm thấy gói hoặc tải bản cũ đã bị xóa khỏi kho.
- Trong script, thêm `-y` để không hỏi xác nhận: <mark>sudo apt-get install -y nginx</mark>. Dùng `apt-get` trong script vì output của nó ổn định, `apt` dành cho người gõ tay.

Một gói đã cài những file gì, và một file thuộc gói nào:

```bash
dpkg -L nginx-core | head          # các file của gói
dpkg -S /usr/sbin/nginx            # file này do gói nào cài
```
```
nginx-core: /usr/sbin/nginx
```

Danh sách kho nằm trong `/etc/apt/sources.list.d/`. Phần mềm không có trong kho của Ubuntu (Docker, PostgreSQL bản mới, Node.js...) thường được cài bằng cách thêm kho của chính nhà phát triển, kèm khóa GPG để apt kiểm tra gói không bị giả mạo. Làm theo hướng dẫn trên trang chính thức của phần mềm đó, đừng copy lệnh từ một blog lạ: thêm một kho là cho người khác quyền cài bất cứ thứ gì lên máy bạn với quyền root.

Trên production, bạn không muốn một lần <mark>apt upgrade</mark> tình cờ nâng phiên bản database. Giữ một gói ở phiên bản hiện tại:

```bash
sudo apt-mark hold postgresql-16
apt-mark showhold
```

Ngoài apt, Ubuntu còn có **snap** (<mark>snap install</mark>), gói đóng sẵn mọi thứ cần thiết, tự cập nhật. Trên server, ưu tiên apt cho các thành phần chính vì dễ kiểm soát phiên bản hơn.

#### Ổ đĩa: còn bao nhiêu chỗ

```bash
df -h
```
```
Filesystem      Size  Used Avail Use% Mounted on
/dev/sda1       9.6G  2.1G  7.5G  22% /
tmpfs           984M     0  984M   0% /dev/shm
/dev/sda15      105M  6.1M   99M   6% /boot/efi
```

<mark>df</mark> (disk free) cho biết từng phân vùng còn trống bao nhiêu. Cột `Mounted on` là nhánh nào của cây thư mục nằm trên phân vùng đó: mọi thứ ở đây nằm trên `/`. Server có ổ dữ liệu riêng thì sẽ thấy thêm một dòng, ví dụ `/var/lib/postgresql`. <mark>lsblk</mark> cho thấy các ổ đĩa vật lý và cách chúng được chia.

Khi ổ đầy, câu hỏi tiếp theo là **cái gì đang chiếm chỗ**. Dùng <mark>du</mark> (disk usage), đi từ trên xuống:

```bash
sudo du -h --max-depth=1 / 2>/dev/null | sort -h | tail -5
```
```
212M    /var
487M    /snap
1.4G    /usr
2.1G    /
```

Thấy thư mục nào lớn thì đi sâu vào thư mục đó, lặp lại. Công cụ <mark>ncdu</mark> (<mark>sudo apt install ncdu</mark>) làm việc này bằng giao diện có thể bấm phím di chuyển, rất tiện.

Thủ phạm thường gặp: log không được xoay vòng, file backup cũ, Docker image cũ (`/var/lib/docker`), file tạm của app, file core dump.

#### Thử phá: làm đầy ổ đĩa

Chụp snapshot máy lab trước cho chắc (bài 1). Tạo một file lớn chiếm hết chỗ trống:

```bash
sudo fallocate -l $(df --output=avail -B1 / | tail -1) /var/tmp/bigfile
df -h /
```
```
Filesystem      Size  Used Avail Use% Mounted on
/dev/sda1       9.6G  9.1G     0 100% /
```

Gọi app:

```bash
curl localhost:8000/health
curl -X POST localhost:8000/todos -d '{"title": "ổ đầy"}'
```
```
{"status": "ok"}
curl: (52) Empty reply from server
```

Đọc log:

```bash
journalctl -u todo -n 20 -o cat | grep Error
```
```
OSError: [Errno 28] No space left on device
```

Một lần nữa, health check vẫn báo ổn trong khi app không ghi được dữ liệu. Để ý `Used` (9.1G) cộng `Avail` (0) không bằng `Size` (9.6G): ext4 giữ lại khoảng 5% dung lượng chỉ cho root dùng, để hệ thống vẫn thở được khi user thường làm đầy ổ. Bạn vẫn dùng sudo được, vẫn đăng nhập được, nhưng app chạy bằng user `todo` thì không ghi được nữa.

Dọn dẹp:

```bash
sudo rm /var/tmp/bigfile
```

#### Ổ đầy mà du không thấy gì

Một tình huống kinh điển: <mark>df</mark> báo 100%, nhưng cộng hết <mark>du</mark> lại chỉ được một nửa. Thường là do một file **đã bị xóa nhưng vẫn đang được một process mở**. Ví dụ ai đó <mark>rm</mark> một file log 5 GB trong khi app vẫn đang ghi vào nó: tên file biến mất (nên du không thấy), nhưng dữ liệu chỉ thật sự được giải phóng khi process đóng file.

Tìm những file như vậy:

```bash
sudo lsof +L1
```
```
COMMAND  PID USER  FD  TYPE DEVICE   SIZE/OFF NLINK  NODE NAME
python3 3012 todo   3w  REG    8,1 5368709120     0 40213 /var/log/myapp.log (deleted)
```

Restart process đó là chỗ trống quay lại. Bài học: muốn làm rỗng một file log đang được ghi, dùng <mark>truncate -s 0 file</mark> thay vì <mark>rm</mark>.

Một kiểu đầy khác: hết **inode**. Mỗi file chiếm một inode, và số inode của phân vùng là cố định. Hàng triệu file nhỏ (session, cache) có thể dùng hết inode trong khi dung lượng còn nhiều. Triệu chứng là báo "No space left on device" dù <mark>df -h</mark> còn trống. Kiểm tra bằng <mark>df -i</mark>.

#### RAM: free không phải là còn trống

```bash
free -h
```
```
               total        used        free      shared  buff/cache   available
Mem:           1.9Gi       310Mi       1.0Gi       1.1Mi       690Mi       1.6Gi
Swap:             0B          0B          0B
```

- `used`: RAM các process đang dùng thật.
- `buff/cache`: RAM Linux đang dùng làm bộ đệm cho ổ đĩa. Bộ đệm này được trả lại ngay khi process cần.
- **`available`**: con số cần nhìn, ước tính lượng RAM có thể cấp cho process mới.

Nhiều người mới hoảng vì `free` gần bằng 0. Đó là bình thường: Linux dùng RAM rảnh để cache file, vì RAM để không là RAM lãng phí. Chỉ lo khi `available` thấp.

**Swap** là vùng trên ổ đĩa dùng làm RAM dự phòng. Nó giúp tránh bị giết đột ngột, nhưng chậm hơn RAM hàng nghìn lần, nên server dùng swap nhiều thì app sẽ chậm rõ rệt. Máy ảo cloud thường không có swap.

Theo dõi theo thời gian, mỗi giây một dòng:

```bash
vmstat 1
```

Hai cột `si`, `so` (swap in, swap out) khác 0 liên tục là dấu hiệu thiếu RAM.

#### Khi hết RAM: OOM killer

Khi RAM và swap cạn sạch, kernel phải chọn một process để giết, gọi là **OOM killer** (out of memory). Nó gửi SIGKILL, nên process không kịp ghi một dòng log nào. Từ phía app, bạn chỉ thấy nó biến mất với exit code 137 (bài 4). Dấu vết nằm ở log của kernel:

```bash
journalctl -k | grep -i -E "out of memory|oom"
```
```
Out of memory: Killed process 3120 (python3) total-vm:1205844kB, anon-rss:1022116kB, ...
```

Thử an toàn: chạy một lệnh Python xin 200 MB RAM trong một "lồng" chỉ cho phép 50 MB, dùng <mark>systemd-run</mark>:

```bash
sudo systemd-run --scope -p MemoryMax=50M -p MemorySwapMax=0 \
  python3 -c "x = bytearray(200 * 1024 * 1024); print('xong')"
echo $?
```
```
Running as unit: run-r2b5c8e.scope; invocation ID: ...
Killed
137
```

Đây đúng là cơ chế Docker và Kubernetes dùng để giới hạn RAM của container (cgroup). Khi bạn thấy một pod Kubernetes có trạng thái `OOMKilled`, exit code 137, thì chính là chuyện này. Bạn cũng có thể đặt giới hạn cho app todo bằng cách thêm `MemoryMax=100M` vào phần `[Service]` của file unit: thà app todo bị giết và được systemd bật lại, còn hơn để nó kéo cả server chết theo.

#### Thực hành

1. Cài <mark>ncdu</mark>, tìm thư mục lớn nhất trong `/usr`.
2. Tạo 100.000 file rỗng trong `/var/tmp/many` (gợi ý: <mark>mkdir /var/tmp/many && cd /var/tmp/many && seq 1 100000 | xargs touch</mark>). So sánh <mark>df -h</mark> và <mark>df -i</mark> trước và sau. Xóa đi khi xong.
3. Tạo lại tình huống "file đã xóa nhưng còn mở": chạy <mark>python3 -c "import time; f=open('/var/tmp/x','w'); f.write('a'*100_000_000); f.flush(); time.sleep(600)" &</mark>, xóa `/var/tmp/x`, rồi tìm nó bằng <mark>lsof +L1</mark>.
4. Thêm `MemoryMax=100M` vào `todo.service`. Sau khi daemon-reload và restart, <mark>systemctl status todo</mark> hiện thêm thông tin gì ở dòng `Memory:`?
5. Viết một script nhỏ in cảnh báo khi phân vùng `/` dùng quá 80% (gợi ý: <mark>df --output=pcent / | tail -1</mark>), và chạy nó mỗi 5 phút bằng timer của bài 5.

#### Tóm tắt

- <mark>apt update</mark> lấy danh sách gói, <mark>apt upgrade</mark> nâng cấp. Dùng <mark>apt-mark hold</mark> để khóa phiên bản quan trọng. Chỉ thêm kho từ nguồn chính thức.
- <mark>df -h</mark> xem còn bao nhiêu chỗ, <mark>du</mark> hoặc <mark>ncdu</mark> tìm cái gì chiếm chỗ. Kiểm tra cả <mark>df -i</mark>.
- df đầy mà du không thấy: file đã xóa nhưng còn mở, tìm bằng <mark>lsof +L1</mark>. Làm rỗng log bằng truncate, không rm.
- Nhìn cột `available` của <mark>free</mark>, không phải `free`.
- Hết RAM thì OOM killer gửi SIGKILL, exit code 137, dấu vết ở <mark>journalctl -k</mark>. Đặt `MemoryMax` để khoanh vùng thiệt hại.

Bài tiếp theo: bước sang phần mạng với **IP, port, TCP và UDP**.
