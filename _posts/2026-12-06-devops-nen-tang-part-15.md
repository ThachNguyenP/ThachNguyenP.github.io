---
layout: post
title:  "339. DevOps từ số 0 (Bài 15: Dự án: dựng server từ đầu)."
date:   2026-12-06 13:14:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [DevOps, Linux, Nginx]
image: assets/images/post_325/devops-nen-tang.jpg
series: devops-nen-tang
---
Đây là bài tổng hợp. Bạn sẽ thuê một VPS thật, có IP công khai, và đưa app todo lên đó: tên miền riêng, HTTPS, chạy như một service, firewall, SSH chỉ bằng key, backup hằng ngày, tự vá bảo mật. Mọi bước đều đã gặp ở các bài trước, nên bài này chủ yếu là **thứ tự** và **kiểm chứng**. Hãy làm từng bước, kiểm tra xong mới sang bước sau.

Kết quả cuối cùng:

![Kiến trúc server sau khi hoàn thành: DNS, firewall, Nginx với HTTPS, app todo, backup]({{ site.baseurl }}/assets/images/post_339/kien-truc.svg)

Trong bài, `203.0.113.10` là IP của VPS và `todo.example.com` là tên miền. Thay bằng của bạn.

#### Bước 1: Tạo VPS

Chọn một nhà cung cấp bất kỳ (DigitalOcean, Vultr, Hetzner, Linode, AWS Lightsail...) và tạo máy:

- **Hệ điều hành**: Ubuntu 24.04 LTS.
- **Cấu hình**: gói rẻ nhất (1 vCPU, 1 GB RAM) là đủ, khoảng 4–6 USD/tháng. Phần lớn nhà cung cấp tính tiền theo giờ, làm xong xóa đi thì chỉ tốn vài nghìn đồng.
- **Khu vực**: gần người dùng, ví dụ Singapore.
- **Xác thực**: chọn **SSH key**, dán nội dung `~/.ssh/id_ed25519.pub` (bài 11). Không chọn mật khẩu.

Tạo xong, ghi lại IP công khai. Thêm vào `~/.ssh/config` trên máy thật:

```
Host vps-root
    HostName 203.0.113.10
    User root
```

(Một số nhà cung cấp như AWS cho user mặc định là `ubuntu` thay vì `root`. Xem trang quản trị.)

#### Bước 2: Lần đăng nhập đầu tiên

```bash
ssh vps-root
```

Cập nhật hệ thống, đặt múi giờ và tên máy:

```bash
apt update && apt upgrade -y
timedatectl set-timezone Asia/Ho_Chi_Minh
hostnamectl set-hostname todo-vps
```

Tạo user riêng để làm việc, không dùng root nữa (bài 3):

```bash
adduser deploy                       # đặt một mật khẩu mạnh, dùng cho sudo
usermod -aG sudo deploy
rsync --archive --chown=deploy:deploy ~/.ssh /home/deploy
```

Dòng cuối chép thư mục `.ssh` của root (có `authorized_keys` chứa key của bạn) sang user mới, đổi luôn chủ sở hữu.

**Giữ nguyên phiên root này.** Trên máy thật, thêm vào `~/.ssh/config`:

```
Host vps
    HostName 203.0.113.10
    User deploy
```

Mở terminal mới, kiểm tra:

```bash
ssh vps
sudo whoami      # hỏi mật khẩu của deploy, rồi in ra root
```

Vào được và sudo được thì mới đóng phiên root.

#### Bước 3: Khóa cửa

Firewall (bài 12), mở SSH trước, có hẹn giờ tự hoàn tác:

```bash
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow OpenSSH
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo systemd-run --on-active=3m ufw disable
sudo ufw enable
```

Mở terminal mới, <mark>ssh vps</mark> vẫn vào được thì hủy hẹn giờ (<mark>sudo systemctl stop run-uXXX.timer</mark> theo tên lệnh trên in ra).

SSH chỉ bằng key, cấm root:

```bash
sudo tee /etc/ssh/sshd_config.d/10-hardening.conf > /dev/null <<'EOF'
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin no
MaxAuthTries 3
EOF
sudo sshd -t && sudo systemctl reload ssh
sudo sshd -T | grep -E "^(passwordauthentication|permitrootlogin)"
```

Kiểm tra từ máy thật, mỗi lệnh trong một terminal mới:

```bash
ssh vps                                  # vẫn vào được
ssh vps-root                             # Permission denied (publickey)
ssh -o PubkeyAuthentication=no vps       # Permission denied (publickey)
```

fail2ban và cập nhật tự động:

```bash
sudo apt install -y fail2ban
sudo tee /etc/fail2ban/jail.local > /dev/null <<'EOF'
[DEFAULT]
bantime  = 1h
findtime = 10m
maxretry = 5

[sshd]
enabled = true
EOF
sudo systemctl restart fail2ban
cat /etc/apt/apt.conf.d/20auto-upgrades
```

Nếu nhà cung cấp có firewall riêng (cloud firewall, security group), mở đúng ba port 22, 80, 443 ở đó nữa.

#### Bước 4: Cài app

Trên VPS, làm lại bố trí của bài 3:

```bash
sudo useradd --system --no-create-home --shell /usr/sbin/nologin todo
sudo mkdir -p /opt/todo /var/lib/todo
sudo chown todo:todo /var/lib/todo
sudo chmod 750 /var/lib/todo
```

Script `deploy.sh` (bài 13) chạy `sudo` qua SSH, không có ai ngồi gõ mật khẩu. Thay vì cho `deploy` dùng sudo không mật khẩu cho mọi thứ, chỉ cho phép **đúng ba lệnh** mà script cần:

```bash
sudo visudo -f /etc/sudoers.d/deploy
```

```
deploy ALL=(root) NOPASSWD: /usr/bin/install -o root -g root -m 644 /tmp/app.py /opt/todo/app.py, /usr/bin/tee /opt/todo/VERSION, /usr/bin/systemctl restart todo
```

Lệnh phải khớp **chính xác** từng chữ với lệnh trong script. Gõ khác đi (thêm một tham số chẳng hạn), sudo sẽ hỏi mật khẩu như bình thường. Đây vẫn là nguyên tắc quyền tối thiểu: lộ key deploy thì kẻ tấn công cũng chỉ restart được app todo.

Đưa các file systemd lên. Trên máy thật, trong thư mục dự án:

```bash
scp deploy/todo.service deploy/todo-backup.service deploy/todo-backup.timer deploy/todo-backup vps:/tmp/
```

Trên VPS:

```bash
sudo install -m 644 /tmp/todo.service /tmp/todo-backup.service /tmp/todo-backup.timer /etc/systemd/system/
sudo install -m 755 /tmp/todo-backup /usr/local/bin/todo-backup
sudo systemctl daemon-reload
sudo systemctl enable todo todo-backup.timer
```

Chưa start app vì chưa có code. Trên máy thật:

```bash
./deploy.sh vps
```
```
==> deploy 3f2a91c lên vps
{"status": "ok"}
==> xong: vps đang chạy 3f2a91c
```

Lệnh `systemctl restart` trong script cũng khởi động service lần đầu. Kiểm tra trên VPS:

```bash
systemctl status todo --no-pager | head -4
sudo systemctl start todo-backup.timer
systemctl list-timers todo-backup
sudo ss -tlnp | grep 8000        # phải là 127.0.0.1:8000
```

#### Bước 5: Nginx

```bash
sudo apt install -y nginx
sudo tee /etc/nginx/sites-available/todo > /dev/null <<'EOF'
server {
    listen 80;
    server_name todo.example.com;

    access_log /var/log/nginx/todo.access.log;
    error_log  /var/log/nginx/todo.error.log;

    client_max_body_size 1m;

    location ~ /\.(?!well-known) {
        deny all;
    }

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
sudo sed -i 's/# server_tokens off;/server_tokens off;/' /etc/nginx/nginx.conf
sudo nginx -t && sudo systemctl reload nginx
```

Kiểm tra từ máy thật, giả lập tên miền vì DNS chưa có:

```bash
curl -H "Host: todo.example.com" http://203.0.113.10/health
```
```
{"status": "ok"}
```

#### Bước 6: Tên miền

Ở trang quản lý DNS của tên miền (bài 9), tạo record:

| Loại | Tên | Giá trị | TTL |
|---|---|---|---|
| A | `todo` | `203.0.113.10` | 300 |

Kiểm tra, cả từ nameserver gốc lẫn từ resolver công cộng:

```bash
dig +short example.com NS                        # nameserver của tên miền
dig +short @ns1.nha-cung-cap-dns.com todo.example.com   # hỏi thẳng nameserver đó
dig +short @1.1.1.1 todo.example.com             # hỏi một resolver công cộng
```
```
203.0.113.10
```

Khi đã ra đúng IP:

```bash
curl http://todo.example.com/health
```

Nếu tên miền dùng Cloudflare, tạm để chế độ "DNS only" (đám mây màu xám) cho record này, để bước tiếp theo xin chứng chỉ trực tiếp từ server của bạn.

#### Bước 7: HTTPS với Let's Encrypt

**Let's Encrypt** là CA miễn phí, cấp chứng chỉ tự động. **certbot** là công cụ xin chứng chỉ, tự sửa cấu hình Nginx, và tự gia hạn.

```bash
sudo apt install -y certbot python3-certbot-nginx
sudo certbot --nginx -d todo.example.com
```

certbot hỏi email và yêu cầu đồng ý điều khoản, sau đó:

1. Tạo một file thử thách, Let's Encrypt gọi vào `http://todo.example.com/.well-known/acme-challenge/...` để xác minh bạn thật sự kiểm soát tên miền. Vì vậy port 80 phải mở và DNS phải trỏ đúng.
2. Nhận chứng chỉ, lưu ở `/etc/letsencrypt/live/todo.example.com/`.
3. Sửa file site của Nginx: thêm `listen 443 ssl`, đường dẫn chứng chỉ, và một khối chuyển hướng HTTP sang HTTPS.

(Khối chặn file ẩn ở bước 5 viết là `/\.(?!well-known)` chính là để chừa lại đường dẫn `/.well-known/` mà Let's Encrypt cần.)

Xem certbot đã sửa gì:

```bash
sudo cat /etc/nginx/sites-available/todo
```
```nginx
server {
    server_name todo.example.com;
    ...
    listen 443 ssl; # managed by Certbot
    ssl_certificate /etc/letsencrypt/live/todo.example.com/fullchain.pem; # managed by Certbot
    ssl_certificate_key /etc/letsencrypt/live/todo.example.com/privkey.pem; # managed by Certbot
    include /etc/letsencrypt/options-ssl-nginx.conf; # managed by Certbot
    ssl_dhparam /etc/letsencrypt/ssl-dhparams.pem; # managed by Certbot
}
server {
    if ($host = todo.example.com) {
        return 301 https://$host$request_uri;
    } # managed by Certbot

    listen 80;
    server_name todo.example.com;
    return 404; # managed by Certbot
}
```

Kiểm tra:

```bash
curl -I http://todo.example.com/health       # 301, Location: https://...
curl https://todo.example.com/health         # {"status": "ok"}
curl -svo /dev/null https://todo.example.com 2>&1 | grep -E "expire date|issuer"
```

Gia hạn tự động: certbot cài sẵn một timer systemd, chạy hai lần mỗi ngày và chỉ gia hạn khi chứng chỉ sắp hết hạn.

```bash
systemctl list-timers | grep certbot
sudo certbot renew --dry-run
```

`--dry-run` chạy thử toàn bộ quá trình gia hạn với server thử nghiệm của Let's Encrypt. Thành công nghĩa là bạn có thể quên chuyện gia hạn, nhưng không nên quên **theo dõi**: Let's Encrypt đã ngừng gửi email nhắc hết hạn, nên hãy tự kiểm tra số ngày còn lại của chứng chỉ (bài tập ở bài 10), ví dụ bằng một timer chạy mỗi ngày.

#### Bước 8: Kiểm tra toàn bộ

Một server "xong" khi bạn đã **kiểm chứng**, không phải khi đã gõ xong lệnh.

**Từ bên ngoài** (máy thật):

```bash
nc -zv -w 3 203.0.113.10 22      # mở
nc -zv -w 3 203.0.113.10 80      # mở
nc -zv -w 3 203.0.113.10 443     # mở
nc -zv -w 3 203.0.113.10 8000    # timeout: app không lộ ra ngoài
curl -fsS https://todo.example.com/health
```

**Trên server**:

```bash
sudo ss -tlnp                         # chỉ 22, 80, 443 nghe trên 0.0.0.0 / [::]
sudo ufw status
systemctl --failed                    # không có service nào lỗi
systemctl list-timers                 # todo-backup, certbot, apt (unattended-upgrades)
sudo fail2ban-client status sshd
```

**Khởi động lại**: <mark>sudo reboot</mark>, đợi một phút, gọi lại `https://todo.example.com/health`. Mọi thứ phải tự lên mà bạn không phải làm gì.

**Backup và restore**. Backup chưa thử restore thì chưa phải là backup:

```bash
sudo systemctl start todo-backup
ls /var/backups/todo/

# giả lập mất dữ liệu
sudo systemctl stop todo
sudo rm /var/lib/todo/todos.json

# restore
sudo install -o todo -g todo -m 644 /var/backups/todo/todos-$(date +%F).json /var/lib/todo/todos.json
sudo systemctl start todo
curl -s https://todo.example.com/todos
```

Lưu ý backup đang nằm **trên cùng một máy**: máy hỏng ổ là mất cả hai. Bước nâng cấp tự nhiên là copy bản backup ra nơi khác mỗi ngày (một máy khác qua rsync, hoặc object storage như S3), một bài tập rất tốt cho giai đoạn sau.

#### Bước 9: Ghi lại

Tạo file `README.md` trong repository của app, ghi:

- Server ở đâu (nhà cung cấp, khu vực, IP), tên miền quản lý DNS ở đâu.
- Cách deploy (`./deploy.sh vps`).
- Vị trí các thứ quan trọng: code, dữ liệu, log, backup, cấu hình Nginx.
- Cách restore từ backup.

Ba tháng sau, người đọc file này có thể chính là bạn, lúc 2 giờ sáng.

Dựng lại toàn bộ bằng tay một lần nữa, từ đầu, trên một VPS mới, và đo thời gian. Bạn sẽ thấy rõ bao nhiêu bước có thể sai và vì sao giai đoạn tiếp theo của lộ trình là **tự động hóa**: script, Docker, CI/CD, Terraform, Ansible.

#### Dọn dẹp

Nếu không giữ server lại, xóa VPS trên trang quản trị (và snapshot, backup của nhà cung cấp nếu có) để không bị tính tiền tiếp, rồi xóa record DNS. Một record DNS trỏ về một IP bạn không còn sở hữu có thể bị người khác chiếm dụng (subdomain takeover).

#### Tóm tắt

- Thứ tự: tạo VPS với SSH key, tạo user riêng, firewall, khóa SSH, fail2ban, rồi mới cài app, Nginx, DNS, HTTPS.
- Luôn giữ một phiên đang mở khi thay đổi SSH hoặc firewall. Hẹn giờ tự hoàn tác.
- Script deploy dùng sudo cho đúng những lệnh nó cần, khai báo trong `/etc/sudoers.d/`.
- certbot xin và tự gia hạn chứng chỉ Let's Encrypt. Kiểm tra bằng `renew --dry-run`, và tự theo dõi ngày hết hạn.
- Kiểm chứng từ bên ngoài và bên trong, reboot thử, restore thử. Ghi lại mọi thứ trong README.

Bài tiếp theo, bài cuối: **Debug khi server có sự cố**, một quy trình để không bao giờ phải đoán mò.
