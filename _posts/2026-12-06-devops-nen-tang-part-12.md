---
layout: post
title:  "336. DevOps từ số 0 (Bài 12: Firewall và bảo mật server cơ bản)."
date:   2026-12-06 13:11:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [DevOps, Linux, Security]
image: assets/images/post_325/devops-nen-tang.jpg
series: devops-nen-tang
---
Một server có IP công khai bị quét ngay trong vài phút đầu tiên sau khi được tạo. Không phải ai đó nhắm vào bạn: có hàng nghìn con bot chạy suốt ngày đêm, thử mọi địa chỉ IP trên Internet, gõ cửa port 22 với `root/123456`, `admin/admin`, tìm database để quên mật khẩu, tìm trang quản trị chưa vá. Bài này dựng những lớp bảo vệ tối thiểu mà **mọi** server cần có trước khi ra Internet.

Nguyên tắc chung chỉ có một: **giảm bề mặt tấn công**. Thứ gì không cần lộ ra thì không lộ, ai không cần quyền thì không có quyền, phần mềm thì luôn được vá.

#### Firewall với ufw

Firewall quyết định gói tin nào được vào máy. Linux có sẵn firewall trong kernel (netfilter, điều khiển qua `nftables`/`iptables`), nhưng cú pháp khá khó. Ubuntu có **ufw** (uncomplicated firewall) làm lớp vỏ dễ dùng.

Chính sách chuẩn cho một web server: **chặn mọi kết nối đi vào, trừ đúng những port cần thiết**; cho phép mọi kết nối đi ra.

```bash
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow OpenSSH          # port 22, LUÔN mở trước khi bật
sudo ufw allow 80/tcp           # HTTP
sudo ufw allow 443/tcp          # HTTPS
```

> **Cảnh báo:** bật firewall mà quên mở SSH là tự khóa mình ở ngoài server. Kết nối hiện tại có thể vẫn sống, nhưng lần SSH sau sẽ timeout. Trên VPS, lối thoát duy nhất là console web của nhà cung cấp.

Một mẹo của dân vận hành trước khi làm thay đổi nguy hiểm: **hẹn giờ tự hoàn tác**.

```bash
sudo systemd-run --on-active=3m ufw disable
sudo ufw enable
```

`systemd-run` in ra tên của hẹn giờ, dạng `Running timer as unit: run-u123.timer`. Nếu sau khi bật mà bạn vẫn SSH vào được từ một terminal mới, hủy hẹn giờ bằng <mark>sudo systemctl stop run-u123.timer</mark>. Nếu bị khóa ngoài, đợi 3 phút là firewall tự tắt.

Xem trạng thái:

```bash
sudo ufw status verbose
```
```
Status: active
Logging: on (low)
Default: deny (incoming), allow (outgoing), disabled (routed)

To                         Action      From
--                         ------      ----
22/tcp (OpenSSH)           ALLOW IN    Anywhere
80/tcp                     ALLOW IN    Anywhere
443/tcp                    ALLOW IN    Anywhere
22/tcp (OpenSSH (v6))      ALLOW IN    Anywhere (v6)
...
```

Các thao tác khác:

```bash
sudo ufw status numbered                  # đánh số các luật
sudo ufw delete 3                         # xóa luật số 3
sudo ufw allow from 203.0.113.10 to any port 22 proto tcp   # SSH chỉ từ IP văn phòng
sudo ufw limit OpenSSH                    # chặn IP mở quá 6 kết nối trong 30 giây
sudo ufw deny 3306                        # chặn hẳn port MySQL
```

Hai điều cần biết:

- **Firewall của cloud**: AWS (security group), DigitalOcean, Hetzner... đều có firewall riêng nằm **ngoài** máy. Dùng cả hai lớp. Khi debug "timeout", nhớ kiểm tra cả hai.
- **Docker vượt mặt ufw**: khi chạy container với `-p 8080:80`, Docker tự thêm luật netfilter của nó, và port đó mở ra Internet **bất kể ufw nói gì**. Khi tới giai đoạn container, bind port vào `127.0.0.1` (`-p 127.0.0.1:8080:80`) trừ khi thật sự muốn mở.

#### Thử nghiệm: refused và timeout

Kiểm chứng bảng lỗi của bài 8. Trên máy lab, tạm tắt firewall và mở một port bằng nc, nghe trên mọi card mạng:

```bash
sudo ufw disable
nc -lk 9999
```

Trên máy thật:

```bash
nc -zv -w 3 192.168.64.5 9999    # succeeded
nc -zv -w 3 192.168.64.5 9998    # Connection refused: tới được máy, không ai nghe
```

Bật lại firewall (luật SSH đã có từ trước) và thử lại port 9999:

```bash
nc -zv -w 3 192.168.64.5 9999    # Operation timed out
```

Có người nghe ở port 9999, nhưng ufw lặng lẽ vứt gói tin đi, nên client chỉ biết chờ. **Timeout là dấu hiệu đặc trưng của firewall.**

#### Khóa SSH

Sau khi đã đăng nhập được bằng key (bài 11), tắt đăng nhập bằng mật khẩu, và cấm root đăng nhập trực tiếp.

Trên Ubuntu, đừng sửa `/etc/ssh/sshd_config`. Tạo một file riêng trong `/etc/ssh/sshd_config.d/`:

```bash
sudo tee /etc/ssh/sshd_config.d/10-hardening.conf > /dev/null <<'EOF'
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin no
MaxAuthTries 3
EOF
```

Vì sao tên file bắt đầu bằng `10-`? Với phần lớn tùy chọn của sshd, **giá trị đọc được đầu tiên sẽ thắng**, và các file trong thư mục được đọc theo thứ tự tên. Ảnh cloud của Ubuntu thường có sẵn một file như `50-cloud-init.conf` có thể chứa `PasswordAuthentication yes`. File `10-` được đọc trước nên giá trị của bạn có hiệu lực.

Kiểm tra trước khi áp dụng, vì sshd lỗi cấu hình là không ai vào được:

```bash
sudo sshd -t                                    # kiểm tra cú pháp, im lặng là ổn
sudo sshd -T | grep -E "^(passwordauthentication|permitrootlogin|maxauthtries)"
```
```
maxauthtries 3
permitrootlogin no
passwordauthentication no
```

`sshd -T` in ra cấu hình **thật sự có hiệu lực** sau khi gộp mọi file, cách chắc chắn nhất để biết file của bạn có thắng không. Áp dụng:

```bash
sudo systemctl reload ssh
```

Quy tắc vàng: **giữ nguyên phiên SSH đang mở**, mở một terminal mới và thử đăng nhập. Chỉ đóng phiên cũ khi phiên mới vào được. Kiểm tra mật khẩu đã bị tắt:

```bash
ssh -o PubkeyAuthentication=no lab
```
```
ubuntu@192.168.64.5: Permission denied (publickey).
```

Server không còn đề nghị phương thức mật khẩu nữa.

Đổi SSH sang port khác (ví dụ 2222) làm log bớt ồn nhưng không làm server an toàn hơn đáng kể: bot quét mọi port. Đăng nhập chỉ bằng key mới là lớp bảo vệ thật.

#### fail2ban: tự chặn kẻ dò mật khẩu

Bài 6 đã đếm được những IP dò SSH trong `auth.log`. **fail2ban** làm việc đó tự động: đọc log, IP nào thất bại quá nhiều lần trong một khoảng thời gian thì bị firewall chặn một thời gian.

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
sudo fail2ban-client status sshd
```
```
Status for the jail: sshd
|- Filter
|  |- Currently failed: 0
|  `- Total failed:     0
`- Actions
   |- Currently banned: 0
   |- Total banned:     0
   `- Banned IP list:
```

Trên VPS thật, sau một ngày bạn sẽ thấy danh sách này dài ra. Tự gỡ chặn khi chính bạn gõ sai: <mark>sudo fail2ban-client set sshd unbanip 203.0.113.10</mark>.

Khi SSH đã chỉ nhận key, bot không thể đoán trúng, nên fail2ban chủ yếu giúp log gọn và tiết kiệm tài nguyên. Nó phát huy hơn khi áp cho những thứ có đăng nhập bằng mật khẩu, như trang quản trị web.

#### Cập nhật bảo mật tự động

Phần lớn vụ hack server không dùng kỹ thuật cao siêu nào, chỉ khai thác lỗ hổng **đã có bản vá từ lâu** mà không ai cài. Ubuntu có sẵn **unattended-upgrades**, tự cài các bản vá bảo mật mỗi ngày. Kiểm tra nó đang bật:

```bash
cat /etc/apt/apt.conf.d/20auto-upgrades
```
```
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
```

Nếu chưa có, bật bằng <mark>sudo dpkg-reconfigure -plow unattended-upgrades</mark>. Xem nó đã làm gì trong `/var/log/unattended-upgrades/`.

Một số bản vá (kernel, thư viện hệ thống) chỉ có hiệu lực sau khi khởi động lại. Khi đó file `/var/run/reboot-required` xuất hiện, và lời chào lúc SSH vào sẽ nhắc `*** System restart required ***`. Lên lịch reboot vào giờ ít người dùng, đừng để nó tồn đọng hàng tháng.

#### Danh sách kiểm tra cho server mới

| Hạng mục | Cách làm | Bài |
|---|---|---|
| Không dùng root hằng ngày | User riêng có sudo | 3 |
| Mỗi app một user riêng | `User=` trong systemd, quyền tối thiểu | 3, 5 |
| SSH chỉ bằng key | `PasswordAuthentication no`, `PermitRootLogin no` | 11, 12 |
| Chỉ mở port cần thiết | ufw + firewall của cloud: 22, 80, 443 | 12 |
| App, database chỉ nghe `127.0.0.1` | Kiểm tra bằng <mark>ss -tlnp</mark> | 8 |
| Chặn dò mật khẩu | fail2ban | 12 |
| Vá bảo mật tự động | unattended-upgrades, reboot định kỳ | 12 |
| Bí mật không nằm trong code | `EnvironmentFile` quyền `600`, không commit | 5, 13 |
| HTTPS | Let's Encrypt, tự gia hạn | 15 |
| Có backup, và đã thử restore | Timer backup, copy ra máy khác | 5 |

Hãy chạy <mark>sudo ss -tlnp</mark> trên mọi server bạn quản lý. Mỗi dòng có địa chỉ `0.0.0.0` hoặc `[::]` là một cánh cửa nhìn ra ngoài: bạn có giải thích được vì sao nó cần mở không?

#### Thực hành

1. Bật ufw trên máy lab với chính sách ở trên, có hẹn giờ tự hoàn tác. Kiểm tra SSH vẫn vào được, rồi hủy hẹn giờ.
2. Thêm luật chỉ cho SSH từ IP của máy thật (xem trong <mark>who</mark> hoặc biến `SSH_CLIENT`), xóa luật `OpenSSH` chung. Kiểm tra lại.
3. Áp dụng file `10-hardening.conf`, kiểm tra bằng `sshd -T` và bằng lệnh `ssh -o PubkeyAuthentication=no`.
4. Cài fail2ban, rồi từ máy thật cố tình SSH bằng một user không tồn tại 6 lần liên tiếp (<mark>ssh hacker@192.168.64.5</mark>). IP máy thật có bị chặn không? Gỡ chặn nó.
5. Chạy <mark>sudo unattended-upgrade --dry-run -d</mark> và đọc xem nó sẽ cài những gì.

#### Tóm tắt

- Server có IP công khai bị quét liên tục. Nguyên tắc: giảm bề mặt tấn công.
- ufw: chặn mọi kết nối vào, chỉ mở 22, 80, 443. Luôn mở SSH trước khi bật, và hẹn giờ tự hoàn tác khi đổi luật nguy hiểm. Firewall vứt gói tin thì client thấy timeout.
- Khóa SSH bằng file trong `sshd_config.d/` có tên đứng đầu, kiểm tra bằng `sshd -t` và `sshd -T`, giữ phiên cũ trong lúc thử.
- fail2ban tự chặn IP dò mật khẩu. unattended-upgrades tự vá bảo mật.
- Docker có thể mở port vượt qua ufw. Nhớ điều này ở giai đoạn sau.

Bài tiếp theo: **Git cho DevOps**, vì mọi thứ, kể cả hạ tầng, đều sẽ trở thành code.
