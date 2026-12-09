---
layout: post
title:  "335. DevOps từ số 0 (Bài 11: SSH, cửa chính vào mọi server)."
date:   2026-12-06 13:10:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [DevOps, Linux, Networking]
image: assets/images/post_325/devops-nen-tang.jpg
series: devops-nen-tang
---
**SSH** (Secure Shell) là cách bạn vào mọi server Linux: một kết nối được mã hóa, mở ra một shell trên máy ở xa. Nhưng SSH còn làm được nhiều hơn thế: copy file, chạy lệnh từ xa trong script, mở đường hầm tới một database không có mặt trên Internet. Bài này đi từ đăng nhập bằng key tới một script deploy đầu tiên.

#### Lần kết nối đầu tiên

Đến giờ bạn vào máy lab bằng <mark>multipass shell</mark>. Từ bài này, hãy vào như vào một server thật: bằng SSH. Phía client là lệnh <mark>ssh</mark> trên máy bạn, phía server là chương trình **sshd** nghe ở port 22.

Lần đầu kết nối tới một máy, SSH hỏi:

```
The authenticity of host '192.168.64.5 (192.168.64.5)' can't be established.
ED25519 key fingerprint is SHA256:Xb3k0Qz2r6yQv7WcKj1aGm8sLh4p9TfVnEoUiR5dYwI.
Are you sure you want to continue connecting (yes/no/[fingerprint])?
```

Mỗi server có một **host key** riêng, như dấu vân tay. Trả lời `yes`, dấu vân tay được lưu vào `~/.ssh/known_hosts` trên máy bạn. Những lần sau, nếu dấu vân tay khác đi, SSH sẽ từ chối với cảnh báo đỏ chót:

```
@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@
@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @
@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@
```

Có hai khả năng: có người đang đứng giữa giả mạo server (hiếm, nhưng là lý do cảnh báo này tồn tại), hoặc server đã được cài lại và có host key mới (thường gặp: bạn xóa máy ảo rồi tạo lại với cùng IP). Khi **chắc chắn** là trường hợp thứ hai, xóa dấu vân tay cũ:

```bash
ssh-keygen -R 192.168.64.5
```

#### Đăng nhập bằng key thay vì mật khẩu

Mật khẩu có thể bị đoán, bị dò, bị lộ. Cách chuẩn là dùng **cặp khóa**:

![Xác thực SSH bằng cặp khóa: private key ở máy bạn, public key trên server]({{ site.baseurl }}/assets/images/post_335/ssh-key.svg)

- **Private key**: nằm trên máy bạn, **không bao giờ** rời khỏi máy, không gửi cho ai, không commit lên Git.
- **Public key**: chép lên server, vào file `~/.ssh/authorized_keys` của user bạn muốn đăng nhập. Ai xem được cũng không sao.
- Khi đăng nhập, server gửi một thử thách, máy bạn ký bằng private key, server kiểm tra chữ ký bằng public key. Private key không bao giờ đi qua mạng.

Tạo cặp khóa trên **máy thật**:

```bash
ssh-keygen -t ed25519 -C "laptop-2026"
```
```
Generating public/private ed25519 key pair.
Enter file in which to save the key (/Users/you/.ssh/id_ed25519):
Enter passphrase (empty for no passphrase):
```

- `-t ed25519`: loại khóa hiện đại, ngắn và an toàn. Gặp hệ thống quá cũ không hỗ trợ thì mới dùng `-t rsa -b 4096`.
- `-C`: ghi chú để sau này biết khóa nào của máy nào.
- **Passphrase**: mật khẩu bảo vệ chính file private key. Laptop bị mất thì khóa vẫn an toàn. Nên đặt, và dùng **ssh-agent** để chỉ phải gõ một lần mỗi phiên: <mark>ssh-add</mark> (trên macOS thêm `--apple-use-keychain` để lưu vào Keychain).

Kết quả là hai file: `~/.ssh/id_ed25519` (private) và `~/.ssh/id_ed25519.pub` (public).

Chép public key vào máy lab. Với server cho đăng nhập bằng mật khẩu, lệnh chuẩn là <mark>ssh-copy-id user@host</mark>. Máy Multipass không cho đăng nhập bằng mật khẩu, nên ta nhờ <mark>multipass exec</mark> một lần:

```bash
multipass exec lab -- bash -c "echo '$(cat ~/.ssh/id_ed25519.pub)' >> ~/.ssh/authorized_keys"
ssh ubuntu@192.168.64.5
```

Với VPS ở bài 15, bạn dán public key vào trang quản trị khi tạo máy, nhà cung cấp sẽ tự đặt nó vào `authorized_keys`.

#### Quyền của file SSH

SSH rất khó tính về quyền, vì file key mà người khác đọc hoặc sửa được thì không còn an toàn:

| File | Quyền |
|---|---|
| `~/.ssh/` | `700` |
| `~/.ssh/id_ed25519` (private key) | `600` |
| `~/.ssh/authorized_keys` | `600` |
| `~/.ssh/config` | `600` |

Sai quyền, SSH sẽ lặng lẽ bỏ qua key (phía server) hoặc từ chối dùng key:

```
@         WARNING: UNPROTECTED PRIVATE KEY FILE!          @
Permissions 0644 for '/Users/you/.ssh/id_ed25519' are too open.
```

Sửa bằng <mark>chmod 600 ~/.ssh/id_ed25519</mark>.

#### File ~/.ssh/config

Gõ <mark>ssh ubuntu@192.168.64.5</mark> mỗi lần thì mệt. Tạo `~/.ssh/config` trên máy thật:

```
Host lab
    HostName 192.168.64.5
    User ubuntu
    IdentityFile ~/.ssh/id_ed25519

Host *
    ServerAliveInterval 30
```

Giờ chỉ cần <mark>ssh lab</mark>. Mọi công cụ dựa trên SSH (scp, rsync, git, Ansible, VS Code Remote) đều đọc file này, nên tên `lab` dùng được ở khắp nơi. `ServerAliveInterval` gửi tín hiệu giữ kết nối mỗi 30 giây, tránh bị ngắt khi để yên.

#### Chạy lệnh và copy file từ xa

Chạy một lệnh rồi thoát luôn, không mở shell:

```bash
ssh lab 'systemctl is-active todo'
ssh lab 'df -h / && free -h'
```

Copy file:

```bash
scp app.py lab:/tmp/                  # máy thật -> server
scp lab:/var/log/syslog ./            # server -> máy thật
rsync -avz ./site/ lab:/tmp/site/     # đồng bộ cả thư mục, chỉ gửi phần thay đổi
```

<mark>rsync</mark> hơn scp ở chỗ chỉ gửi những gì khác biệt, chạy lại nhiều lần vẫn nhanh. Chú ý dấu `/` cuối `./site/`: có dấu là copy **nội dung** thư mục, không có là copy **cả thư mục**. Tùy chọn `--delete` xóa ở đích những file không còn ở nguồn, cực kỳ nguy hiểm nếu gõ nhầm đích, nên luôn chạy thử với `--dry-run` trước.

#### Script deploy đầu tiên

Ghép tất cả lại: sửa code trên máy thật, một lệnh là app trên server được cập nhật. Giả sử bạn giữ một bản `app.py` trong thư mục `todo/` trên máy thật (bài 13 sẽ đưa nó vào Git). Tạo `deploy.sh` cạnh nó:

```bash
#!/usr/bin/env bash
set -euo pipefail
HOST=${1:-lab}

echo "==> copy code lên $HOST"
scp -q app.py "$HOST":/tmp/app.py

echo "==> cài đặt và restart"
ssh "$HOST" 'sudo install -o root -g root -m 644 /tmp/app.py /opt/todo/app.py \
  && sudo systemctl restart todo'

echo "==> kiểm tra"
sleep 1
ssh "$HOST" 'curl -fsS localhost:8000/health'
echo
```

```bash
chmod +x deploy.sh
./deploy.sh
```
```
==> copy code lên lab
==> cài đặt và restart
==> kiểm tra
{"status": "ok"}
```

<mark>install</mark> là "cp có thêm chown và chmod" trong một lệnh. Script dừng ngay ở bước lỗi nhờ `set -e`, và bước cuối báo lỗi nếu app không lên nhờ `curl -f`. Đây chính là phiên bản thô sơ của thứ mà CI/CD sẽ làm tự động ở giai đoạn sau.

#### Đường hầm: port forwarding

App todo chỉ nghe trên `127.0.0.1` của máy lab, từ máy thật không gọi được (bài 8). Nhưng SSH có thể mở một **đường hầm**: một port trên máy bạn được nối, qua kết nối SSH đã mã hóa, tới một địa chỉ phía server.

```bash
ssh -N -L 8000:127.0.0.1:8000 lab
```

Đọc: lắng nghe port `8000` trên máy bạn (`-L`, local), mọi thứ đi vào được chuyển tới `127.0.0.1:8000` **nhìn từ phía máy lab**. `-N` nghĩa là không mở shell, chỉ giữ đường hầm. Giữ lệnh đó chạy, mở terminal khác trên máy thật:

```bash
curl localhost:8000/todos
```

Bạn đang gọi app trên máy lab mà không mở thêm port nào ra ngoài. Đây là cách chuẩn để vào những thứ không bao giờ nên có mặt trên Internet: database, trang quản trị nội bộ, dashboard. Ví dụ quản lý PostgreSQL trên server bằng công cụ trên laptop: <mark>ssh -N -L 5432:127.0.0.1:5432 server</mark> rồi trỏ công cụ vào `localhost:5432`.

Hai biến thể bạn sẽ gặp:

- **ProxyJump**: server nằm trong mạng riêng, chỉ vào được qua một máy trung gian (bastion, jump host): <mark>ssh -J bastion app-server</mark>, hoặc dòng `ProxyJump bastion` trong `~/.ssh/config`.
- **Agent forwarding** (`ssh -A`): cho server dùng ssh-agent trên máy bạn. Tiện nhưng nguy hiểm: ai có root trên server đó dùng được khóa của bạn trong lúc bạn đang kết nối. Ưu tiên ProxyJump.

#### Khi SSH không vào được

Thêm `-v` (hoặc `-vvv`) để SSH kể từng bước:

```bash
ssh -v lab
```
```
debug1: Connecting to 192.168.64.5 [192.168.64.5] port 22.
debug1: Connection established.
...
debug1: Offering public key: /Users/you/.ssh/id_ed25519 ED25519 SHA256:...
debug1: Server accepts key: /Users/you/.ssh/id_ed25519 ED25519 SHA256:...
debug1: Authentication succeeded (publickey).
```

Đọc lỗi theo bảng của bài 8:

| Lỗi | Nhìn vào đâu |
|---|---|
| `Connection timed out` | Sai IP, firewall, security group chưa mở port 22 |
| `Connection refused` | sshd không chạy, hoặc nghe port khác |
| `Permission denied (publickey)` | Đã tới được sshd nhưng key bị từ chối: sai user, key chưa có trong `authorized_keys`, sai quyền file trên server, hoặc dùng nhầm key |

Phía server, sshd ghi rõ lý do từ chối, xem bằng <mark>sudo journalctl -u ssh -n 50</mark> (cần có một đường khác để vào máy, như <mark>multipass shell</mark> hay console web của nhà cung cấp VPS).

#### Thử phá

1. Trên máy lab, <mark>chmod 777 ~/.ssh/authorized_keys</mark>. Từ máy thật thử <mark>ssh lab</mark>. Vào máy lab bằng <mark>multipass shell lab</mark> rồi đọc <mark>sudo journalctl -u ssh -n 20</mark> để tìm dòng sshd giải thích vì sao từ chối. Sửa lại `600`.
2. Thử <mark>ssh root@192.168.64.5</mark>. Chuyện gì xảy ra, và tại sao đó là điều tốt?

#### Thực hành

1. Thêm cấu hình cho `lab` vào `~/.ssh/config` và kiểm tra <mark>ssh lab</mark>, <mark>scp</mark>, <mark>rsync</mark> đều dùng được tên này.
2. Sửa `app.py` trên máy thật (ví dụ đổi nội dung health thành `{"status": "ok", "version": 2}`), chạy `./deploy.sh`, và kiểm tra thay đổi đã lên.
3. Mở đường hầm tới app, rồi mở `http://localhost:8000/todos` bằng trình duyệt trên máy thật.
4. Xem lại `~/.ssh/authorized_keys` trên máy lab. Có những key nào? Key nào là của Multipass?

#### Tóm tắt

- Lần đầu kết nối, host key được lưu vào `known_hosts`. Cảnh báo "host identification has changed" chỉ bỏ qua khi biết chắc server vừa được cài lại.
- Đăng nhập bằng cặp khóa ed25519 có passphrase. Private key không rời khỏi máy, public key nằm trong `authorized_keys` trên server.
- `~/.ssh` là `700`, các file bên trong là `600`.
- `~/.ssh/config` đặt tên ngắn cho server, mọi công cụ dùng chung.
- <mark>ssh host 'lệnh'</mark>, scp, rsync đủ để viết một script deploy đơn giản.
- <mark>ssh -L</mark> mở đường hầm tới dịch vụ chỉ nghe trên `127.0.0.1`. Dùng ProxyJump thay vì agent forwarding.

Bài tiếp theo: **Firewall và bảo mật server cơ bản**, khóa cửa trước khi đưa server ra Internet.
