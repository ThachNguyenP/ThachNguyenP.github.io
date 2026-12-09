---
layout: post
title:  "329. DevOps từ số 0 (Bài 5: systemd, chạy app như một service)."
date:   2026-12-06 13:04:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [DevOps, Linux]
image: assets/images/post_325/devops-nen-tang.jpg
series: devops-nen-tang
---
Bài 4 kết thúc với một danh sách vấn đề: chạy app bằng `&` hay `nohup` thì app không tự lên khi máy khởi động lại, crash thì không ai bật lại, log không ai giữ. Trên Linux hiện đại, người làm những việc đó là **systemd**. Bài này biến app todo thành một service thật sự, rồi dùng systemd thay cho cron để chạy backup hằng ngày.

#### systemd là gì

systemd là process đầu tiên được kernel chạy khi máy khởi động (PID 1). Nó có nhiều vai trò:

- **Quản lý service**: khởi động service theo đúng thứ tự, theo dõi, chạy lại khi crash, dừng khi tắt máy.
- **Thu log** (journald): giữ stdout, stderr của mọi service, bài 6 sẽ dùng.
- **Hẹn giờ** (timer): chạy việc định kỳ, thay cron.
- Và nhiều thứ khác: mạng, DNS (bài 9), đăng nhập...

Mỗi thứ systemd quản lý gọi là một **unit**, mô tả bằng một file text. Unit kết thúc bằng `.service` là service, `.timer` là bộ hẹn giờ, `.socket`, `.mount`...

#### Điều khiển service bằng systemctl

Xem trạng thái service SSH, service mà bạn đang dùng để vào máy:

```bash
systemctl status ssh
```
```
● ssh.service - OpenBSD Secure Shell server
     Loaded: loaded (/usr/lib/systemd/system/ssh.service; disabled; preset: enabled)
     Active: active (running) since Sun 2026-12-06 13:20:11 +07; 1h 2min ago
TriggeredBy: ● ssh.socket
       Docs: man:sshd(8)
   Main PID: 1288 (sshd)
      Tasks: 1 (limit: 2275)
     Memory: 2.3M (peak: 4.1M)
        CPU: 41ms
     CGroup: /system.slice/ssh.service
             └─1288 "sshd: /usr/sbin/sshd -D [listener] 0 of 10-100 startups"
```

Ba dòng quan trọng nhất:

- **Loaded**: file unit nằm ở đâu, có được bật tự khởi động (`enabled`) không. Trên Ubuntu 24.04 SSH được kích hoạt qua `ssh.socket` nên `ssh.service` hiện `disabled`, đó là bình thường.
- **Active**: đang chạy (`active (running)`), đã dừng (`inactive`), hay bị lỗi (`failed`), từ lúc nào.
- **Main PID**: process chính. Bên dưới (`CGroup`) là mọi process con của service.

Cuối output là vài dòng log gần nhất, thường đủ để biết vì sao service lỗi.

| Lệnh | Tác dụng |
|---|---|
| <mark>sudo systemctl start todo</mark> | Chạy ngay |
| <mark>sudo systemctl stop todo</mark> | Dừng (gửi SIGTERM, chờ, rồi SIGKILL) |
| <mark>sudo systemctl restart todo</mark> | Dừng rồi chạy lại |
| <mark>sudo systemctl reload nginx</mark> | Đọc lại cấu hình không cần dừng (nếu service hỗ trợ) |
| <mark>sudo systemctl enable todo</mark> | Tự chạy khi khởi động máy |
| <mark>sudo systemctl enable --now todo</mark> | enable và start luôn |
| <mark>sudo systemctl disable todo</mark> | Không tự chạy khi khởi động nữa |
| <mark>systemctl is-active todo</mark> | In `active` hoặc `inactive`, tiện cho script |
| <mark>systemctl list-units --failed</mark> | Những service đang lỗi |
| <mark>systemctl cat todo</mark> | In nội dung file unit đang có hiệu lực |

Phân biệt hai cặp hay nhầm: **start/stop** là ngay bây giờ, **enable/disable** là lần khởi động sau. Một service có thể đang chạy nhưng chưa enable, reboot xong là mất.

#### Viết unit cho app todo

File unit của phần mềm cài bằng apt nằm ở `/usr/lib/systemd/system/`. File **của bạn** đặt ở `/etc/systemd/system/`. Tạo `/etc/systemd/system/todo.service`:

```bash
sudo tee /etc/systemd/system/todo.service > /dev/null <<'EOF'
[Unit]
Description=Todo API (series DevOps từ số 0)
After=network.target

[Service]
User=todo
Group=todo
WorkingDirectory=/var/lib/todo
Environment=HOST=127.0.0.1
Environment=PORT=8000
Environment=DATA_FILE=/var/lib/todo/todos.json
ExecStart=/usr/bin/python3 /opt/todo/app.py
Restart=on-failure
RestartSec=2

# Bảo mật: app chỉ ghi được vào /var/lib/todo
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
ReadWritePaths=/var/lib/todo

[Install]
WantedBy=multi-user.target
EOF
```

(Lệnh <mark>sudo tee file</mark> là cách ghi vào file cần quyền root. Viết <mark>sudo cat > file</mark> sẽ không được, vì phần `>` do shell của bạn xử lý, bằng quyền của bạn, trước khi sudo kịp chạy.)

Giải thích từng phần:

**[Unit]**: mô tả và thứ tự. `After=network.target` nghĩa là khởi động sau khi mạng đã được cấu hình.

**[Service]**: cách chạy.

- `User`, `Group`: chạy bằng user `todo` đã tạo ở bài 3.
- `WorkingDirectory`: thư mục làm việc. Nhờ dòng này, kể cả quên `DATA_FILE` thì app vẫn ghi vào đúng `/var/lib/todo`.
- `Environment`: biến môi trường. Với mật khẩu, API key, dùng `EnvironmentFile=/etc/todo/env` trỏ tới một file quyền `600`, để bí mật không nằm trong file unit mà ai cũng đọc được.
- `ExecStart`: lệnh chạy, **phải là đường dẫn tuyệt đối**. systemd không dùng PATH của bạn.
- `Restart=on-failure`: chạy lại khi app thoát với exit code khác 0 hoặc bị giết bởi tín hiệu bất thường. `RestartSec=2`: chờ 2 giây trước khi chạy lại.
- Nhóm bảo mật: `ProtectSystem=strict` biến cả hệ thống file thành chỉ đọc với app, `ReadWritePaths` mở lại đúng thư mục dữ liệu. `ProtectHome` giấu `/home`. `NoNewPrivileges` cấm app leo thang quyền. Chỉ vài dòng mà nếu app bị hack, kẻ tấn công gần như không ghi được gì lên máy.

**[Install]**: `WantedBy=multi-user.target` nghĩa là khi enable, service sẽ được chạy trong quá trình khởi động bình thường của server.

Nạp file mới và chạy:

```bash
sudo systemctl daemon-reload        # bắt buộc mỗi lần tạo hoặc sửa file unit
sudo systemctl enable --now todo
systemctl status todo
```
```
● todo.service - Todo API (series DevOps từ số 0)
     Loaded: loaded (/etc/systemd/system/todo.service; enabled; preset: enabled)
     Active: active (running) since Sun 2026-12-06 14:30:02 +07; 3s ago
   Main PID: 2410 (python3)
      Tasks: 1 (limit: 2275)
     Memory: 9.8M (peak: 10.1M)
        CPU: 52ms
     CGroup: /system.slice/todo.service
             └─2410 /usr/bin/python3 /opt/todo/app.py

Dec 06 14:30:02 lab systemd[1]: Started todo.service - Todo API (series DevOps từ số 0).
Dec 06 14:30:02 lab python3[2410]: todo app listening on 127.0.0.1:8000, data file: /var/lib/todo/todos.json
```

```bash
curl localhost:8000/todos
```

Dữ liệu từ bài 3 vẫn còn, vì nằm trong `/var/lib/todo`.

#### Kiểm chứng: crash và reboot

Giết app thật thô bạo, giả lập một lần crash:

```bash
sudo kill -9 $(systemctl show -p MainPID --value todo)
sleep 3
systemctl status todo | head -5
```
```
● todo.service - Todo API (series DevOps từ số 0)
     Loaded: loaded (/etc/systemd/system/todo.service; enabled; preset: enabled)
     Active: active (running) since Sun 2026-12-06 14:32:15 +07; 1s ago
   Main PID: 2488 (python3)
```

PID mới, thời gian chạy mới: systemd đã bật lại app sau 2 giây. Giờ thử với SIGTERM:

```bash
sudo kill $(systemctl show -p MainPID --value todo)
systemctl is-active todo
```
```
inactive
```

Lần này app **không** được bật lại. Với `Restart=on-failure`, systemd coi SIGTERM là "có người muốn dừng nó", không phải lỗi. Muốn chạy lại trong mọi trường hợp thì dùng `Restart=always`. Bật lại app bằng <mark>sudo systemctl start todo</mark>.

Cuối cùng, khởi động lại cả máy:

```bash
sudo reboot
```

Đợi vài giây, <mark>multipass shell lab</mark> rồi <mark>curl localhost:8000/health</mark>. App đã tự lên mà bạn không phải làm gì.

#### Sửa cấu hình một service có sẵn

Không sửa thẳng file trong `/usr/lib/systemd/system/`, lần cập nhật gói sau sẽ ghi đè mất. Dùng:

```bash
sudo systemctl edit nginx
```

Lệnh này mở một file **override** (`/etc/systemd/system/nginx.service.d/override.conf`), chỉ chứa những dòng bạn muốn thay đổi, ví dụ:

```ini
[Service]
Restart=always
```

Lưu lại là xong, <mark>systemctl edit</mark> tự chạy `daemon-reload`. <mark>systemctl cat nginx</mark> sẽ in ra cả file gốc lẫn phần override.

#### Timer: chạy việc định kỳ

Cron vẫn dùng được, nhưng timer của systemd có ưu điểm: log nằm chung chỗ với mọi service khác, xem được lần chạy trước có lỗi không, và chạy bù nếu máy tắt đúng lúc đến giờ.

Backup dữ liệu todo mỗi ngày. Đầu tiên là script:

```bash
sudo tee /usr/local/bin/todo-backup > /dev/null <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
mkdir -p /var/backups/todo
cp /var/lib/todo/todos.json "/var/backups/todo/todos-$(date +%F).json"
# chỉ giữ 7 bản gần nhất
ls -1t /var/backups/todo/todos-*.json | tail -n +8 | xargs -r rm --
echo "backup xong: $(ls /var/backups/todo | wc -l) bản"
EOF
sudo chmod 755 /usr/local/bin/todo-backup
```

`set -euo pipefail` ở đầu script: dừng ngay khi một lệnh lỗi (`-e`), báo lỗi khi dùng biến chưa đặt (`-u`), và coi cả dây pipe là lỗi nếu một khâu lỗi. Nên đặt dòng này ở đầu mọi script bash.

Một service chạy script, và một timer gọi service đó:

```bash
sudo tee /etc/systemd/system/todo-backup.service > /dev/null <<'EOF'
[Unit]
Description=Backup dữ liệu todo

[Service]
Type=oneshot
ExecStart=/usr/local/bin/todo-backup
EOF

sudo tee /etc/systemd/system/todo-backup.timer > /dev/null <<'EOF'
[Unit]
Description=Backup dữ liệu todo mỗi ngày

[Timer]
OnCalendar=*-*-* 02:00:00
Persistent=true

[Install]
WantedBy=timers.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable --now todo-backup.timer
systemctl list-timers todo-backup
```
```
NEXT                        LEFT     LAST PASSED UNIT              ACTIVATES
Mon 2026-12-07 02:00:00 +07 11h left -    -      todo-backup.timer todo-backup.service
```

- `Type=oneshot`: service chạy xong rồi thoát, không phải chạy mãi.
- `OnCalendar=*-*-* 02:00:00`: 2 giờ sáng mỗi ngày. Kiểm tra cú pháp bằng <mark>systemd-analyze calendar "*-*-* 02:00:00"</mark>.
- `Persistent=true`: nếu máy tắt lúc 2 giờ, chạy bù ngay khi bật lên.

Chạy thử ngay mà không đợi đến 2 giờ: <mark>sudo systemctl start todo-backup</mark>, rồi <mark>ls /var/backups/todo</mark>.

#### Thử phá

**1. Sai đường dẫn.** Sửa `ExecStart` thành `/usr/bin/python /opt/todo/app.py` (thiếu số 3), <mark>daemon-reload</mark>, <mark>restart</mark>:

```
     Active: activating (auto-restart) (Result: exit-code) since ...; 1s ago
    Process: 2711 ExecStart=/usr/bin/python /opt/todo/app.py (code=exited, status=203/EXEC)
```

`status=203/EXEC` là mã lỗi của systemd, nghĩa là không chạy được file trong `ExecStart`: sai đường dẫn, thiếu quyền chạy, hoặc dòng `#!` hỏng.

**2. Port đặc quyền.** Sửa lại `ExecStart` cho đúng, đổi `PORT=80`. Port dưới 1024 chỉ root mới mở được:

```bash
journalctl -u todo -n 5 --no-pager
```
```
Dec 06 14:40:11 lab python3[2790]: PermissionError: [Errno 13] Permission denied
Dec 06 14:40:11 lab systemd[1]: todo.service: Main process exited, code=exited, status=1/FAILURE
Dec 06 14:40:11 lab systemd[1]: todo.service: Failed with result 'exit-code'.
Dec 06 14:40:13 lab systemd[1]: todo.service: Scheduled restart job, restart counter is at 4.
```

systemd vẫn cần mẫn chạy lại, nhưng app chết ngay mỗi lần. Đây là một **crash loop**, sẽ gặp lại y hệt ở Kubernetes với tên `CrashLoopBackOff`. Chạy lại cũng không giúp gì, phải đọc log để tìm nguyên nhân. Nhớ đổi lại `PORT=8000`. (Cách đúng để có port 80 là đặt Nginx phía trước, bài 14.)

#### Thực hành

1. Đổi sang `Restart=always`, kiểm chứng rằng <mark>kill</mark> thường cũng không dừng được app. Vậy muốn dừng thì phải làm gì?
2. Chuyển ba dòng `Environment=` sang một file `/etc/todo/env` (quyền `600`, chủ `root`) và dùng `EnvironmentFile=`.
3. Dùng <mark>systemd-analyze security todo</mark> để xem điểm bảo mật của service. Thử bỏ nhóm dòng bảo mật đi rồi chạy lại để so sánh.
4. Sửa timer để chạy backup mỗi 15 phút (`OnCalendar=*:0/15`), xem <mark>list-timers</mark>, rồi trả về như cũ.

#### Tóm tắt

- systemd là PID 1, quản lý service, log và timer.
- start/stop là bây giờ, enable/disable là lần khởi động sau. Sửa file unit xong phải <mark>daemon-reload</mark>.
- File unit của bạn ở `/etc/systemd/system/`. Sửa service có sẵn bằng <mark>systemctl edit</mark>.
- `Restart=on-failure` bật lại app khi crash. `User=` và nhóm `Protect*` giới hạn quyền của app.
- `status=203/EXEC` là sai `ExecStart`. App chết liên tục là crash loop: đọc log, đừng chỉ restart.
- Timer thay cron, có log và chạy bù.

Bài tiếp theo: **Log và xử lý văn bản**, đọc những gì app và hệ thống đang nói.
