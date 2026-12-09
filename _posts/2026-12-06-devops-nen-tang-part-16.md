---
layout: post
title:  "340. DevOps từ số 0 (Bài 16: Debug khi server có sự cố)."
date:   2026-12-06 13:15:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [DevOps, Linux, Networking]
image: assets/images/post_325/devops-nen-tang.jpg
series: devops-nen-tang
---
"Website không vào được." Tin nhắn đến lúc 11 giờ đêm, không kèm thêm thông tin gì. Người mới thường làm một trong hai việc: restart mọi thứ và cầu may, hoặc mở tung server ra nhìn ngẫu nhiên. Cả hai đều chậm, và cách thứ nhất còn xóa mất dấu vết. Bài cuối của series ghép mọi công cụ đã học thành một **quy trình**: đi theo đường đi của request, từ ngoài vào trong, mỗi bước loại bớt một nửa số khả năng.

#### Tư thế trước khi bắt tay

- **Xác định triệu chứng chính xác.** "Không vào được" là timeout, là trang lỗi 502, hay là cảnh báo chứng chỉ? Với tất cả người dùng hay chỉ một người? Từ lúc nào? Tự mình tái hiện được lỗi trước khi làm gì khác.
- **Hỏi: cái gì vừa thay đổi?** Phần lớn sự cố xảy ra ngay sau một thay đổi: một lần deploy, một lần sửa cấu hình, một bản cập nhật gói, một chứng chỉ vừa hết hạn, một record DNS vừa sửa. Nếu có thay đổi gần đây và nghi ngờ nó, **hoàn tác trước, tìm hiểu sau**: người dùng cần hệ thống chạy lại, nguyên nhân có thể tìm sau.
- **Quan sát trước khi hành động.** Đọc log, chụp lại trạng thái (<mark>systemctl status</mark>, <mark>ss</mark>, <mark>df</mark>) trước khi restart. Restart có thể làm hệ thống chạy lại, nhưng cũng xóa mất thứ cho biết vì sao nó hỏng, và nó sẽ hỏng lại.
- **Mỗi lần chỉ thay đổi một thứ.** Sửa ba chỗ cùng lúc, hệ thống chạy lại, bạn không biết chỗ nào mới là nguyên nhân.
- **Ghi lại dòng thời gian.** Mấy giờ phát hiện, đã thử gì, kết quả ra sao. Bạn sẽ cần nó cho bản postmortem ở cuối bài.

#### Cái gì vừa thay đổi

```bash
git log --oneline -5                                   # lần deploy gần nhất (trên máy bạn)
cat /opt/todo/VERSION                                  # server đang chạy commit nào
tail -20 /var/log/apt/history.log                      # gói nào vừa được cài, cập nhật
sudo find /etc -mmin -120 -type f                      # file cấu hình nào sửa trong 2 giờ qua
last reboot | head -3                                  # máy có vừa khởi động lại không
journalctl --since "1 hour ago" -p warning --no-pager  # mọi cảnh báo, lỗi trong 1 giờ qua
```

#### Đi theo đường đi của request

Một request tới `https://todo.example.com/todos` đi qua một chuỗi các chặng. Hỏng ở bất kỳ chặng nào, người dùng đều thấy "không vào được". Kiểm tra từng chặng theo thứ tự, **từ phía người dùng đi vào**:

![Quy trình debug từ ngoài vào trong: DNS, mạng và firewall, TLS, Nginx, app, tài nguyên máy]({{ site.baseurl }}/assets/images/post_340/debug-flow.svg)

| Chặng | Câu hỏi | Lệnh | Bài |
|---|---|---|---|
| 1. DNS | Tên miền có trỏ đúng IP không? | <mark>dig +short todo.example.com</mark>, so với <mark>dig @1.1.1.1</mark> | 9 |
| 2. Mạng, firewall | Có tới được port 443 không? | <mark>nc -zv -w 3 IP 443</mark> | 8, 12 |
| 3. TLS | Chứng chỉ còn hạn, đúng tên không? | <mark>curl -svo /dev/null https://...</mark> | 10 |
| 4. Nginx | Nginx chạy không, trả mã gì, error.log nói gì? | <mark>curl -i</mark>, <mark>systemctl status nginx</mark>, `todo.error.log` | 14 |
| 5. App | App chạy không, nghe đúng chỗ không, log nói gì? | <mark>systemctl status todo</mark>, <mark>journalctl -u todo</mark>, <mark>ss -tlnp</mark>, <mark>curl localhost:8000/health</mark> | 4, 5, 6 |
| 6. Tài nguyên | Ổ đĩa, RAM, CPU còn không? | <mark>df -h</mark>, <mark>df -i</mark>, <mark>free -h</mark>, <mark>uptime</mark>, <mark>journalctl -k</mark> | 7 |

Mẹo để đi nhanh: **bắt đầu từ giữa**. Chạy <mark>curl -sv https://todo.example.com/health</mark> từ máy bạn. Output của lệnh này trả lời luôn ba chặng đầu: có tra được tên không, có kết nối được không, TLS có ổn không, rồi mã trạng thái cho biết request đã đi được tới đâu:

- `Could not resolve host`: dừng ở chặng 1.
- `Connection timed out`: chặng 2, nghi firewall, IP sai, máy tắt.
- `Connection refused`: chặng 2, tới được máy nhưng Nginx không nghe.
- Lỗi chứng chỉ: chặng 3.
- 502, 504: đã tới Nginx, vấn đề ở chặng 5 (hoặc 6).
- 500: đã tới app, app chạy lỗi, đọc log app.
- 200 nhưng người dùng vẫn báo lỗi: vấn đề có thể nằm ở phía họ (DNS cache cũ, mạng công ty chặn), hoặc ở một chức năng cụ thể chứ không phải cả hệ thống.

#### Kiểm tra nhanh 60 giây trên server

Khi đã SSH vào được server mà chưa rõ hướng, chạy lần lượt mấy lệnh này. Chúng cho bạn bức tranh tổng thể trong một phút:

```bash
uptime                          # load average, máy vừa reboot không
journalctl -k -n 20 --no-pager  # kernel có kêu gì không: OOM, lỗi ổ đĩa
free -h                         # cột available
df -h && df -i                  # ổ đĩa và inode
vmstat 1 5                      # CPU (us, sy, wa), swap (si, so)
systemctl --failed              # service nào đang lỗi
sudo ss -tlnp                   # ai đang nghe ở đâu
journalctl -p err -b --no-pager | tail -20   # lỗi kể từ lần khởi động này
```

#### Sáu tình huống thường gặp

**1. Timeout từ bên ngoài, nhưng trên server mọi thứ chạy.**

`curl` từ máy bạn bị timeout, SSH vào server thì <mark>curl localhost</mark> vẫn trả 200. Request không tới được Nginx. Kiểm tra theo thứ tự: DNS có trỏ đúng IP của **server này** không (có thể ai đó vừa đổi DNS, hoặc server được tạo lại với IP mới); <mark>sudo ufw status</mark> còn mở 443 không; firewall của nhà cung cấp; Nginx có nghe trên `0.0.0.0:443` không (<mark>ss -tlnp</mark>).

**2. 502 Bad Gateway.**

Nginx sống, app không. Xem <mark>systemctl status todo</mark>: nếu thấy `activating (auto-restart)` và restart counter tăng dần, đó là crash loop. Đọc <mark>journalctl -u todo -n 50</mark> để tìm dòng lỗi **đầu tiên** của mỗi lần chạy. Nguyên nhân hay gặp: bản deploy mới có lỗi cú pháp (hoàn tác bằng cách deploy lại commit trước), thiếu biến môi trường, ai đó đổi quyền thư mục dữ liệu, port bị process khác chiếm (`Address already in use`).

**3. Chậm, hoặc 504.**

Đo bằng <mark>curl -w</mark> (bài 10) để biết chậm ở chặng nào. Nếu TTFB cao: app đang chậm. Trên server, <mark>top</mark> xem có process nào ăn hết CPU không, load average so với số CPU; cột `wa` cao nghĩa là chờ ổ đĩa; `si`/`so` trong <mark>vmstat</mark> khác 0 nghĩa là thiếu RAM, đang dùng swap. Nếu tài nguyên đều ổn, cái chậm nằm ở thứ app đang chờ: database, API bên ngoài.

**4. Health check báo ổn, nhưng chức năng hỏng.**

Bạn đã gặp hai lần: ở bài 3 (sai quyền) và bài 7 (đầy ổ đĩa). `/health` trả 200, còn POST thì lỗi. Log của app có câu trả lời: `Permission denied` thì kiểm tra quyền bằng <mark>namei -l</mark> và <mark>sudo -u todo</mark>; `No space left on device` thì <mark>df -h</mark>, <mark>df -i</mark>, <mark>du</mark>, <mark>lsof +L1</mark>. Bài học kèm theo: health check tốt phải kiểm tra cả những thứ app cần để làm việc (ghi được dữ liệu, kết nối được database), không chỉ "process còn sống".

**5. Trình duyệt báo chứng chỉ hết hạn.**

Gia hạn tự động đã hỏng từ một lúc nào đó. Xem lý do:

```bash
sudo certbot certificates                    # ngày hết hạn
journalctl -u certbot --since "30 days ago"  # các lần gia hạn tự động
sudo certbot renew --dry-run                 # thử lại, đọc lỗi
```

Nguyên nhân hay gặp: ai đó đóng port 80 (Let's Encrypt cần nó để xác minh), DNS đã đổi sang trỏ nơi khác, file cấu hình Nginx bị sửa tay làm hỏng phần certbot quản lý. Sửa xong thì <mark>sudo certbot renew</mark> và <mark>sudo systemctl reload nginx</mark>. Rồi thêm một kiểm tra số ngày còn lại của chứng chỉ để lần sau biết trước.

**6. Không SSH vào được.**

Dùng bảng lỗi của bài 11. Timeout: firewall, IP của bạn bị fail2ban chặn (thử từ mạng khác, ví dụ 4G điện thoại), hoặc máy treo. Refused: sshd không chạy. `Permission denied (publickey)`: key, user, quyền file `authorized_keys`. Khi mọi cửa đều đóng, dùng **console web** của nhà cung cấp VPS: nó như ngồi trước màn hình của máy, không đi qua SSH hay firewall. Hãy thử đăng nhập vào console đó một lần **trước khi** có sự cố, để biết nó ở đâu và cần mật khẩu nào (user `deploy` có mật khẩu từ bài 15).

#### Và tình huống thứ bảy: app biến mất không để lại dấu vết

App đang chạy thì chết, log của app không có dòng lỗi nào, systemd báo `status=9/KILL` hoặc exit code 137. Ai đó đã gửi SIGKILL, và kẻ tình nghi số một là OOM killer (bài 7):

```bash
journalctl -k | grep -i -E "out of memory|killed process"
```

Thấy tên app của bạn thì đã có câu trả lời. Câu hỏi tiếp theo là vì sao RAM hết: app bị rò rỉ bộ nhớ, tải tăng đột biến, hay một process khác trên máy (một job backup, một lệnh chạy tay) giành mất RAM.

#### Sau sự cố: postmortem

Hệ thống chạy lại rồi chưa phải là xong. Viết một bản **postmortem** ngắn, kể cả cho sự cố nhỏ trên server cá nhân:

```markdown
## Sự cố: todo.example.com trả 502 trong 25 phút, 06/12/2026

**Ảnh hưởng:** mọi request lỗi 502 từ 23:05 tới 23:30.

**Dòng thời gian**
- 22:58 deploy commit a1b2c3d (thêm endpoint /stats)
- 23:05 phát hiện 502 qua kiểm tra health định kỳ
- 23:12 journalctl cho thấy app crash ngay khi khởi động: NameError
- 23:28 deploy lại commit trước đó (9f8e7d6)
- 23:30 hệ thống chạy lại bình thường

**Nguyên nhân gốc:** commit a1b2c3d gọi một hàm chưa được định nghĩa.
deploy.sh chỉ kiểm tra /health sau 1 giây, lúc đó app chưa kịp crash lần đầu.

**Điều làm tốt:** hoàn tác bằng cách deploy commit trước, không sửa nóng trên server.

**Việc cần làm**
- [ ] deploy.sh kiểm tra health nhiều lần trong 10 giây, lỗi thì tự deploy lại bản trước
- [ ] chạy `python3 -m py_compile app.py` trước khi deploy
```

Hai nguyên tắc: **không đổ lỗi cho người** (blameless), vì câu hỏi là "hệ thống thiếu gì mà một lỗi nhỏ đi được tới production", không phải "ai gõ sai"; và **mỗi bản postmortem phải sinh ra việc cần làm** để lỗi đó không lặp lại. Phần lớn công cụ DevOps bạn sắp học (test tự động, CI/CD, giám sát, cảnh báo) chính là câu trả lời cho các mục "việc cần làm" như trên.

#### Bài tập cuối: ngày diễn tập

Nhờ một người bạn (hoặc tự làm, nhưng đợi vài ngày cho quên) làm hỏng máy lab bằng một trong những cách dưới đây, không nói cho bạn biết là cách nào. Bạn chỉ được biết triệu chứng "website không vào được", và phải tìm ra nguyên nhân bằng quy trình ở trên, ghi lại từng bước:

- Đổi `PORT` của app thành 8001 trong file unit.
- <mark>sudo chown root /var/lib/todo</mark>.
- Làm đầy ổ đĩa bằng <mark>fallocate</mark>.
- <mark>sudo ufw delete allow 80/tcp</mark>.
- Thêm một dòng sai cho `todo.lab` vào `/etc/hosts` của máy thật.
- Xóa một dấu `;` trong cấu hình Nginx rồi chạy <mark>sudo systemctl restart nginx</mark> (không có `nginx -t`).
- Dừng app và chạy <mark>nc -lk 127.0.0.1 8000</mark> thay vào.
- <mark>chmod 644</mark> file `/usr/local/bin/todo-backup` rồi đợi timer chạy.

Mỗi cách để lại một dấu vết khác nhau trong những lệnh bạn đã học. Tìm ra được cả tám, bạn đã sẵn sàng cho giai đoạn tiếp theo.

#### Nhìn lại giai đoạn nền tảng

Qua 16 bài, app todo đã đi từ một lệnh <mark>python3 app.py</mark> chạy trong terminal tới một service thật trên Internet. Bạn có thể tự đánh giá mình đã sẵn sàng đi tiếp nếu:

- Dựng được một server như bài 15 mà không cần nhìn bài, trong vòng một giờ.
- Nghe "website lỗi" là biết bắt đầu từ lệnh nào, và đọc output để chia đôi phạm vi nghi ngờ.
- Giải thích được cho người khác sự khác nhau giữa refused và timeout, 502 và 504, `127.0.0.1` và `0.0.0.0`, start và enable, SIGTERM và SIGKILL.
- Không còn sợ màn hình đen của terminal.

Giai đoạn tiếp theo của lộ trình là **scripting và tự động hóa** (Bash nâng cao, Python), rồi **container** với Docker. Bạn sẽ thấy mọi thứ ở đây xuất hiện lại dưới hình dạng mới: Dockerfile là cách viết lại các bước cài app, container là một process có cgroup giới hạn RAM, `docker logs` là journald, healthcheck là `/health`, và port mapping là câu chuyện `127.0.0.1` hay `0.0.0.0`. Nền tảng vững thì phần còn lại chỉ là học thêm cú pháp.

#### Tóm tắt

- Xác định triệu chứng chính xác, hỏi "cái gì vừa thay đổi", quan sát trước khi restart, mỗi lần chỉ đổi một thứ, ghi lại dòng thời gian.
- Đi theo đường đi của request từ ngoài vào: DNS, mạng và firewall, TLS, Nginx, app, tài nguyên. <mark>curl -sv</mark> từ ngoài cho biết request dừng ở chặng nào.
- Kiểm tra nhanh 60 giây: uptime, log kernel, free, df, vmstat, systemctl --failed, ss, journalctl -p err.
- Health check xanh chưa chắc app ổn. App biến mất không lời từ biệt thì nghĩ tới OOM killer.
- Sau mỗi sự cố, viết postmortem không đổ lỗi, có việc cần làm cụ thể.
