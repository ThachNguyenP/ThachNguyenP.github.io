---
layout: post
title:  "327. DevOps từ số 0 (Bài 3: User, group và phân quyền)."
date:   2026-12-06 13:02:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [DevOps, Linux]
image: assets/images/post_325/devops-nen-tang.jpg
series: devops-nen-tang
---
Linux là hệ điều hành nhiều người dùng. Mỗi file thuộc về một user, mỗi chương trình chạy dưới danh nghĩa một user, và kernel kiểm tra quyền ở mỗi lần đọc, ghi, chạy. Hiểu cơ chế này giúp bạn làm hai việc: đọc hiểu lỗi `Permission denied` (một trong những lỗi gặp nhiều nhất), và giới hạn thiệt hại khi một app bị hack.

#### User và group

```bash
whoami        # ubuntu
id
```
```
uid=1000(ubuntu) gid=1000(ubuntu) groups=1000(ubuntu),4(adm),24(cdrom),27(sudo),...
```

- Mỗi **user** có một số định danh **UID**. Kernel chỉ quan tâm con số, tên chỉ để người đọc.
- Mỗi user có một **group chính** và có thể thuộc thêm nhiều **group phụ**. Group giúp chia quyền cho nhiều người một lúc: ai trong group `adm` thì đọc được log hệ thống, ai trong group `sudo` thì được dùng sudo.
- **root** (UID 0) là siêu người dùng, kernel bỏ qua mọi kiểm tra quyền với root.

Danh sách user nằm trong `/etc/passwd`, mỗi dòng một user:

```bash
grep -E "^(root|ubuntu|www-data)" /etc/passwd
```
```
root:x:0:0:root:/root:/bin/bash
www-data:x:33:33:www-data:/var/www:/usr/sbin/nologin
ubuntu:x:1000:1000:Ubuntu:/home/ubuntu:/bin/bash
```

Các cột cách nhau bằng dấu `:`: tên, (mật khẩu, nay nằm ở `/etc/shadow`), UID, GID, mô tả, thư mục nhà, shell. Để ý user `www-data` có shell là `/usr/sbin/nologin`: đây là **user hệ thống**, dành để chạy service (Nginx chạy bằng user này), không ai đăng nhập vào được.

#### root và sudo

Đăng nhập thẳng bằng root rất nguy hiểm: gõ sai một lệnh là hỏng cả máy, và không ai biết ai đã làm gì. Cách làm chuẩn là đăng nhập bằng user thường, khi cần quyền root thì thêm <mark>sudo</mark> trước lệnh:

```bash
cat /etc/shadow          # Permission denied
sudo cat /etc/shadow     # được, vì sudo chạy lệnh bằng quyền root
```

- Chỉ user trong group `sudo` (hoặc được khai báo trong `/etc/sudoers`) mới dùng được sudo.
- Mỗi lần dùng sudo đều được ghi lại trong log (`/var/log/auth.log`), nên biết ai đã làm gì.
- Sửa file sudoers luôn bằng <mark>sudo visudo</mark>, nó kiểm tra cú pháp trước khi lưu. Sửa sai file này bằng trình soạn thảo thường có thể làm bạn mất luôn quyền sudo.
- <mark>sudo -i</mark> mở một shell root. Tiện, nhưng hãy thoát ra (`exit`) ngay khi xong việc.
- <mark>sudo -u todo lệnh</mark> chạy lệnh bằng một user khác, không nhất thiết là root. Rất hay dùng để kiểm tra "app có đọc được file này không".

#### Đọc quyền của file

```bash
ls -l /etc/passwd /etc/shadow ~/todo/app.py
```
```
-rw-r--r-- 1 root   root    1923 Dec  6 13:02 /etc/passwd
-rw-r----- 1 root   shadow  1050 Dec  6 13:02 /etc/shadow
-rw-rw-r-- 1 ubuntu ubuntu  2081 Dec  6 13:20 /home/ubuntu/todo/app.py
```

![Cách đọc chuỗi quyền -rwxr-x--- và cách đổi sang số 750]({{ site.baseurl }}/assets/images/post_327/quyen-file.svg)

Chuỗi 10 ký tự gồm: một ký tự loại file, rồi ba bộ ba quyền cho ba nhóm người:

- **u** (user): chủ sở hữu file, cột thứ ba của <mark>ls -l</mark>.
- **g** (group): những ai thuộc group của file, cột thứ tư.
- **o** (others): tất cả những người còn lại.

Mỗi bộ ba là `r` (read), `w` (write), `x` (execute), dấu `-` là không có quyền đó. Kernel kiểm tra theo thứ tự: nếu bạn là chủ file thì chỉ xét bộ `u`; nếu không phải chủ nhưng thuộc group thì chỉ xét bộ `g`; còn lại xét bộ `o`.

Ý nghĩa của `rwx` **khác nhau** giữa file và thư mục, và chỗ này làm nhiều người bối rối:

| Quyền | Với file | Với thư mục |
|---|---|---|
| `r` | Đọc nội dung | Liệt kê tên các file bên trong (<mark>ls</mark>) |
| `w` | Sửa nội dung | Tạo, xóa, đổi tên file bên trong |
| `x` | Chạy như chương trình | Đi vào (<mark>cd</mark>) và truy cập file bên trong |

Hệ quả quan trọng:

- Muốn đọc `/var/lib/todo/todos.json`, bạn cần `x` trên **mọi thư mục** dọc đường: `/`, `/var`, `/var/lib`, `/var/lib/todo`, và `r` trên chính file đó.
- Quyền **xóa** một file nằm ở thư mục chứa nó (`w` trên thư mục), không phải ở file. File chỉ đọc vẫn bị xóa được nếu thư mục cho phép ghi.

#### Đổi quyền: chmod và chown

Quyền thường được viết bằng số: `r=4`, `w=2`, `x=1`, cộng lại cho mỗi bộ ba.

| Số | Chuỗi | Dùng cho |
|---|---|---|
| 644 | `rw-r--r--` | File thường: chủ sửa được, ai cũng đọc được |
| 600 | `rw-------` | File bí mật: private key SSH, file chứa mật khẩu |
| 640 | `rw-r-----` | File cấu hình chỉ group đọc được |
| 755 | `rwxr-xr-x` | Thư mục và chương trình bình thường |
| 750 | `rwxr-x---` | Thư mục chỉ chủ và group vào được |
| 700 | `rwx------` | Thư mục riêng tư: `~/.ssh` |

```bash
chmod 600 secret.txt         # đặt quyền bằng số
chmod +x deploy.sh           # thêm quyền chạy cho mọi người
chmod u+x,g-w,o= file        # dạng chữ: thêm x cho chủ, bỏ w của group, xóa hết quyền của others
sudo chown todo:todo file    # đổi chủ và group
sudo chown -R todo:todo dir  # đổi cho cả thư mục và mọi thứ bên trong
```

> Khi gặp lỗi Permission denied, đừng bao giờ sửa bằng <mark>chmod 777</mark> (ai cũng đọc, ghi, chạy được). Nó che lỗi đi bằng cách mở toang cửa. Hãy tìm xem **ai** đang cần quyền gì, rồi cấp đúng chừng đó.

File mới tạo có quyền mặc định do **umask** quyết định. Với `022` (của root và các service), file mới là `644`, thư mục mới là `755`. User thường trên Ubuntu có umask `002`, nên file là `664`: đó là lý do `app.py` ở trên có `rw-rw-r--`. Gõ <mark>umask</mark> để xem.

Vài quyền đặc biệt bạn sẽ gặp khi <mark>ls -l</mark>:

- `/tmp` có quyền `drwxrwxrwt`: chữ `t` là **sticky bit**, ai cũng tạo file được nhưng chỉ xóa được file của mình.
- `/usr/bin/passwd` có `-rwsr-xr-x`: chữ `s` là **setuid**, chương trình chạy bằng quyền của chủ file (root) dù ai gọi. Nhờ vậy user thường đổi được mật khẩu của mình trong `/etc/shadow`.

#### Công cụ debug: namei

Khi một đường dẫn dài báo Permission denied, <mark>namei -l</mark> in quyền của **từng cấp** thư mục, chỉ cần nhìn là thấy cấp nào chặn:

```bash
namei -l /home/ubuntu/todo/app.py
```
```
f: /home/ubuntu/todo/app.py
drwxr-xr-x root   root   /
drwxr-xr-x root   root   home
drwxr-x--- ubuntu ubuntu ubuntu
drwxrwxr-x ubuntu ubuntu todo
-rw-rw-r-- ubuntu ubuntu app.py
```

Thư mục `/home/ubuntu` là `drwxr-x---`: others không có `x`, nên một user khác (ví dụ `www-data`) không thể đọc `app.py` dù bản thân file cho phép ai cũng đọc.

#### Áp dụng cho app todo

Hiện app chạy bằng user `ubuntu`, user có quyền sudo. Nếu app bị lỗi bảo mật cho phép kẻ tấn công chạy lệnh, họ có toàn bộ quyền của `ubuntu`. Nguyên tắc **quyền tối thiểu** (least privilege): mỗi app chạy bằng một user riêng, chỉ có quyền ghi vào đúng chỗ nó cần ghi.

Bố trí mới:

| Đường dẫn | Chủ | Quyền | Vì sao |
|---|---|---|---|
| `/opt/todo/app.py` | `root:root` | 644 | App đọc được code nhưng không sửa được code của chính nó |
| `/var/lib/todo/` | `todo:todo` | 750 | Chỗ duy nhất app được ghi |

Tạo user hệ thống `todo`: không có thư mục nhà, không đăng nhập được.

```bash
sudo useradd --system --no-create-home --shell /usr/sbin/nologin todo
id todo
```
```
uid=999(todo) gid=988(todo) groups=988(todo)
```

User hệ thống có UID nhỏ hơn 1000. Số cụ thể trên máy bạn có thể khác.

Chuyển code và tạo thư mục dữ liệu:

```bash
sudo mkdir -p /opt/todo
sudo cp ~/todo/app.py /opt/todo/app.py
sudo chown -R root:root /opt/todo
sudo chmod 644 /opt/todo/app.py

sudo mkdir -p /var/lib/todo
sudo chown todo:todo /var/lib/todo
sudo chmod 750 /var/lib/todo
```

Chạy app bằng user `todo`:

```bash
sudo -u todo DATA_FILE=/var/lib/todo/todos.json python3 /opt/todo/app.py
```

Ở terminal khác, thêm một việc rồi xem file dữ liệu:

```bash
curl -X POST localhost:8000/todos -d '{"title": "Chạy app bằng user riêng"}'
sudo ls -l /var/lib/todo
```
```
-rw-r--r-- 1 todo todo 69 Dec  6 14:05 todos.json
```

File được tạo với chủ là `todo`. Thử xem user `ubuntu` có đọc được không, không dùng sudo:

```bash
cat /var/lib/todo/todos.json
```
```
cat: /var/lib/todo/todos.json: Permission denied
```

File có quyền `644`, ai cũng đọc được, nhưng thư mục `/var/lib/todo` là `750` nên `ubuntu` không vào được. Đúng như ta muốn.

#### Thử phá

Dừng app (Ctrl+C), chạy lại nhưng **quên** biến `DATA_FILE`:

```bash
cd /opt/todo
sudo -u todo python3 /opt/todo/app.py
```

Gọi thử:

```bash
curl localhost:8000/health
curl -X POST localhost:8000/todos -d '{"title": "thử"}'
```
```
{"status": "ok"}
curl: (52) Empty reply from server
```

Còn terminal chạy app in ra:

```
PermissionError: [Errno 13] Permission denied: 'todos.json.tmp'
```

Không có `DATA_FILE`, app ghi vào `todos.json` ở thư mục hiện tại là `/opt/todo`, nơi user `todo` không có quyền ghi. Đây là bài học về đường dẫn tương đối ở bài 2. Và để ý: `/health` vẫn trả `ok` trong khi chức năng chính đã hỏng. Health check chỉ cho biết app còn sống, không cho biết app làm đúng việc. Ta sẽ gặp lại chuyện này ở bài 16.

#### Thực hành

1. Tạo user `alice` bằng <mark>sudo adduser alice</mark> (lệnh tương tác, tạo luôn thư mục nhà). Đăng nhập thử bằng <mark>sudo -iu alice</mark>. Alice có đọc được `~/todo/app.py` của ubuntu không? Dùng <mark>namei -l</mark> để giải thích.
2. Tạo group `devs`, thêm ubuntu và alice vào (<mark>sudo usermod -aG devs alice</mark>). Tạo thư mục `/srv/shared` mà cả hai cùng ghi được, nhưng others không vào được. Lưu ý: phải đăng nhập lại thì group mới có hiệu lực.
3. Tại sao `~/.ssh` phải là `700` và `~/.ssh/id_ed25519` phải là `600`? (Gợi ý: thử nới quyền rồi SSH ở bài 11, SSH sẽ từ chối dùng key.)
4. Xóa user alice: <mark>sudo deluser --remove-home alice</mark>.

#### Tóm tắt

- Mỗi file có chủ, group và ba bộ quyền `rwx` cho chủ, group, others.
- Với thư mục, `x` là quyền đi vào. Đọc một file cần `x` trên mọi thư mục dọc đường.
- Dùng sudo thay vì đăng nhập root. Sửa sudoers bằng visudo.
- Mỗi app chạy bằng một user hệ thống riêng, chỉ ghi được vào thư mục dữ liệu của nó. Không bao giờ sửa lỗi quyền bằng 777.
- <mark>namei -l</mark> và <mark>sudo -u user lệnh</mark> là hai công cụ debug quyền nhanh nhất.

Bài tiếp theo: **Process và tín hiệu**, chuyện gì xảy ra khi bạn bấm Ctrl+C.
