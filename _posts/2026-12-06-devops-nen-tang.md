---
layout: post
title:  "325. DevOps từ số 0 (Bài 1: DevOps là gì và chuẩn bị phòng lab)."
date:   2026-12-06 13:00:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [DevOps, Linux]
image: assets/images/post_325/devops-nen-tang.jpg
series: devops-nen-tang
---
Series này dành cho người mới bước vào DevOps. Nó là **giai đoạn nền tảng**, phần mà nhiều người bỏ qua để nhảy thẳng vào Docker, Kubernetes, rồi bị kẹt ở mọi lỗi liên quan tới Linux và mạng. Học xong 16 bài, bạn tự dựng được một server từ con số 0: cài app, chạy nó như một service, đặt Nginx phía trước, trỏ domain, bật HTTPS, khóa SSH, bật firewall, và biết cách đi tìm nguyên nhân khi có gì đó hỏng.

Lộ trình:

| Bài | Chủ đề | Bạn làm được gì |
|---|---|---|
| 1 | Mở đầu | Hiểu DevOps là gì, dựng máy lab, chạy app mẫu |
| 2 | Shell và hệ thống file | Đi lại, tìm file, nối lệnh bằng pipe |
| 3 | User, group và phân quyền | Đọc và sửa quyền file, dùng sudo đúng cách |
| 4 | Process và tín hiệu | Tìm, theo dõi và dừng một chương trình đang chạy |
| 5 | systemd | Biến app thành service tự khởi động, tự chạy lại |
| 6 | Log và xử lý văn bản | Đọc log, lọc và đếm bằng grep, awk, sort |
| 7 | Gói phần mềm, ổ đĩa, RAM | Cài phần mềm, xử lý đầy ổ đĩa, hết RAM |
| 8 | IP, port, TCP và UDP | Biết app đang nghe ở đâu, ai gọi được tới |
| 9 | DNS | Tra tên miền, hiểu vì sao "đổi DNS rồi mà chưa ăn" |
| 10 | HTTP và HTTPS | Đọc một request bằng curl, kiểm tra chứng chỉ |
| 11 | SSH | Đăng nhập bằng key, copy file, mở đường hầm |
| 12 | Firewall và bảo mật server | Đóng port thừa, chặn dò mật khẩu, tự cập nhật |
| 13 | Git cho DevOps | Branch, merge, rebase, xử lý conflict, pull request |
| 14 | Nginx | Đặt reverse proxy trước app |
| 15 | Dự án: dựng server từ đầu | Ghép tất cả: VPS, domain, HTTPS |
| 16 | Debug khi server có sự cố | Một quy trình tìm lỗi từ ngoài vào trong |

![Bản đồ series: bốn nhóm Linux, Mạng, Bảo mật và công cụ, Dự án]({{ site.baseurl }}/assets/images/post_325/ban-do-series.svg)

Bạn chỉ cần biết dùng máy tính và đã từng viết vài dòng code ở bất kỳ ngôn ngữ nào. Mọi lệnh trong series chạy trên **Ubuntu 24.04**, bản Linux phổ biến nhất trên server.

#### DevOps là gì

Ngày trước, phần mềm thường đi qua hai đội tách biệt:

- **Dev** (developer) viết code, muốn ra tính năng mới càng nhanh càng tốt.
- **Ops** (operations, vận hành) giữ server chạy ổn định, nên càng ít thay đổi càng tốt.

Hai mục tiêu ngược nhau. Dev "ném code qua tường" cho Ops, Ops triển khai bằng tay theo một tài liệu dài, có lỗi thì hai bên đổ cho nhau. Một lần deploy có thể mất cả đêm, nên người ta deploy ít đi, mỗi lần gom thật nhiều thay đổi, và vì thế mỗi lần lại càng dễ hỏng.

**DevOps** là cách làm việc phá bức tường đó: cùng một nhóm chịu trách nhiệm từ lúc viết code tới lúc code chạy trên production, và **tự động hóa** mọi bước lặp lại để có thể thay đổi nhỏ, thường xuyên, an toàn. DevOps trước hết là văn hóa và cách làm, sau đó mới tới công cụ.

Còn **DevOps engineer** (hay platform engineer, SRE tùy công ty) là người xây và giữ cho "đường ống" đó chạy. Một ngày làm việc có thể gồm:

- Viết pipeline để mỗi lần push code là tự test, build, deploy (CI/CD).
- Viết code mô tả hạ tầng: server, mạng, database (Infrastructure as Code).
- Dựng hệ thống theo dõi: metrics, log, cảnh báo.
- Xử lý sự cố khi hệ thống có vấn đề, rồi sửa để nó không lặp lại.
- Giúp developer deploy và debug app của họ.

Điểm chung của tất cả: bạn liên tục làm việc với **Linux, mạng và dòng lệnh**. Docker chạy trên Linux. Kubernetes là một cụm máy Linux nói chuyện với nhau qua mạng. Pipeline CI chạy trên một máy Linux. Khi có gì hỏng, công cụ cấp cao hiếm khi cho bạn câu trả lời, mà bạn phải xuống tầng dưới: process này có chạy không, port kia có mở không, DNS trỏ về đâu, ổ đĩa có đầy không. Đó là lý do series này tồn tại.

#### Dựng phòng lab

Bạn cần một máy Linux để thực hành, và tốt nhất là máy **phá hỏng được**. Không thực hành trên máy công ty hay server thật.

Lựa chọn dễ nhất là **Multipass** của Canonical (công ty làm ra Ubuntu): tạo một máy ảo Ubuntu bằng một lệnh, chạy được trên macOS, Windows và Linux.

Cài đặt:

```bash
# macOS
brew install --cask multipass

# Linux
sudo snap install multipass

# Windows: tải bộ cài ở trang multipass.run
```

Tạo máy ảo tên `lab`, 2 CPU, 2 GB RAM, 10 GB ổ đĩa:

```bash
multipass launch 24.04 --name lab --cpus 2 --memory 2G --disk 10G
```
```
Launched: lab
```

Vào máy:

```bash
multipass shell lab
```
```
Welcome to Ubuntu 24.04.3 LTS (GNU/Linux 6.8.0-87-generic aarch64)
...
ubuntu@lab:~$
```

Dòng <mark>ubuntu@lab:~$</mark> là **dấu nhắc lệnh** (prompt): bạn đang đăng nhập với user `ubuntu`, trên máy tên `lab`, đang đứng ở thư mục `~` (thư mục nhà của bạn). Ký tự `$` cho biết bạn là user thường; khi là `root` nó đổi thành `#`.

Mấy lệnh Multipass bạn sẽ dùng thường xuyên, gõ trên máy thật chứ không phải trong máy ảo:

| Lệnh | Tác dụng |
|---|---|
| <mark>multipass list</mark> | Liệt kê máy ảo, trạng thái và địa chỉ IP |
| <mark>multipass shell lab</mark> | Mở một phiên dòng lệnh vào máy |
| <mark>multipass stop lab</mark> / <mark>start lab</mark> | Tắt / bật máy |
| <mark>multipass snapshot lab</mark> | Chụp lại trạng thái máy (cần tắt máy trước) |
| <mark>multipass restore lab.snapshot1</mark> | Quay về một snapshot |
| <mark>multipass delete lab && multipass purge</mark> | Xóa hẳn máy |

Hãy tập thói quen **chụp snapshot trước khi thử thứ gì nguy hiểm**. Hỏng thì quay lại, mất 10 giây.

Lựa chọn khác nếu bạn không muốn dùng Multipass:

- **OrbStack** (chỉ macOS): nhẹ và nhanh, <mark>orb create ubuntu lab</mark>. Lưu ý máy OrbStack chia sẻ thư mục nhà với máy Mac của bạn, nên hơi khác một server thật. Xem thêm bài [OrbStack & Docker cheatsheet]({{ site.baseurl }}/orbstack-docker/).
- **WSL2** trên Windows: tiện, nhưng mạng và systemd có vài điểm khác server thật.
- **Một VPS** giá rẻ (5–6 USD/tháng): giống thật nhất, nhưng có IP công khai, bị dò mật khẩu ngay từ phút đầu. Bài 15 mới cần tới VPS.

#### App mẫu: một todo API nhỏ

Suốt series, chúng ta sẽ vận hành cùng một app: một API quản lý việc cần làm, viết bằng Python, chỉ dùng thư viện có sẵn nên không phải cài gì thêm. Ubuntu 24.04 đã có sẵn Python 3.12.

App có ba endpoint:

| Method | Đường dẫn | Tác dụng |
|---|---|---|
| GET | `/health` | Trả `{"status": "ok"}`, dùng để kiểm tra app còn sống |
| GET | `/todos` | Danh sách việc cần làm |
| POST | `/todos` | Thêm một việc, body dạng `{"title": "..."}` |

Và đọc cấu hình từ ba biến môi trường: `HOST` (mặc định `127.0.0.1`), `PORT` (mặc định `8000`), `DATA_FILE` (file lưu dữ liệu, mặc định `todos.json`). Mỗi lần nhận request, nó in một dòng log ra màn hình.

Trong máy lab, copy **nguyên khối** dưới đây và dán vào terminal rồi Enter. Khối lệnh này tạo thư mục `~/todo` và ghi code vào file `app.py` (bài 2 sẽ giải thích cú pháp `cat > file <<'EOF'`):

```bash
mkdir -p ~/todo && cat > ~/todo/app.py <<'EOF'
#!/usr/bin/env python3
"""Todo app nhỏ cho series DevOps từ số 0. Chỉ dùng thư viện chuẩn của Python."""
import json
import os
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HOST = os.environ.get("HOST", "127.0.0.1")
PORT = int(os.environ.get("PORT", "8000"))
DATA_FILE = os.environ.get("DATA_FILE", "todos.json")


def load():
    try:
        with open(DATA_FILE) as f:
            return json.load(f)
    except FileNotFoundError:
        return []


def save(todos):
    tmp = DATA_FILE + ".tmp"
    with open(tmp, "w") as f:
        json.dump(todos, f, ensure_ascii=False)
    os.replace(tmp, DATA_FILE)


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def send_json(self, status, body):
        data = json.dumps(body, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path == "/health":
            self.send_json(200, {"status": "ok"})
        elif self.path == "/todos":
            self.send_json(200, load())
        else:
            self.send_json(404, {"error": "not found"})

    def do_POST(self):
        if self.path != "/todos":
            return self.send_json(404, {"error": "not found"})
        length = int(self.headers.get("Content-Length", 0))
        try:
            title = json.loads(self.rfile.read(length))["title"]
        except (ValueError, KeyError, TypeError):
            return self.send_json(400, {"error": 'body phải là JSON {"title": "..."}'})
        todos = load()
        todo = {"id": len(todos) + 1, "title": title, "created_at": int(time.time())}
        todos.append(todo)
        save(todos)
        self.send_json(201, todo)

    def log_message(self, fmt, *args):
        print(f"{self.address_string()} {fmt % args}", flush=True)


if __name__ == "__main__":
    print(f"todo app listening on {HOST}:{PORT}, data file: {DATA_FILE}", flush=True)
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()
EOF
```

Chạy app:

```bash
cd ~/todo
python3 app.py
```
```
todo app listening on 127.0.0.1:8000, data file: todos.json
```

App đang chiếm terminal này. Mở **một terminal thứ hai** trên máy thật, vào lại máy lab bằng <mark>multipass shell lab</mark>, rồi gọi thử bằng `curl` (công cụ gửi request HTTP từ dòng lệnh, bài 10 sẽ đi sâu):

```bash
curl localhost:8000/health
curl -X POST localhost:8000/todos -d '{"title": "Học Linux"}'
curl localhost:8000/todos
```
```
{"status": "ok"}
{"id": 1, "title": "Học Linux", "created_at": 1796542495}
[{"id": 1, "title": "Học Linux", "created_at": 1796542495}]
```

Quay lại terminal đầu, bạn sẽ thấy mỗi request in ra một dòng log:

```
127.0.0.1 "GET /health HTTP/1.1" 200 -
127.0.0.1 "POST /todos HTTP/1.1" 201 -
127.0.0.1 "GET /todos HTTP/1.1" 200 -
```

Bấm **Ctrl+C** để dừng app. Thử gọi lại `curl localhost:8000/health`:

```
curl: (7) Failed to connect to localhost port 8000 after 0 ms: Couldn't connect to server
```

Chạy app kiểu này có rất nhiều vấn đề: đóng terminal là app chết, máy khởi động lại thì app không tự lên, app crash cũng không ai bật lại, log chỉ nằm trên màn hình, app chạy bằng user của bạn với đủ mọi quyền, và chỉ gọi được từ chính máy lab. Mỗi bài trong series sẽ giải quyết một trong những vấn đề đó, và tới bài 15 app sẽ chạy đàng hoàng trên một server thật, có domain và HTTPS.

#### Cách học series này

- **Gõ lại lệnh, đừng chỉ đọc.** Ngón tay nhớ lâu hơn mắt. Copy-paste chỉ dành cho khối code dài.
- **Đọc output.** Phần lớn lỗi tự nói nó là gì, chỉ cần đọc kỹ dòng cuối.
- **Cố tình làm hỏng.** Mỗi bài đều có phần "thử phá". Debug là kỹ năng quan trọng nhất của người làm vận hành, và cách duy nhất để luyện là gặp lỗi thật trong môi trường an toàn.
- **Dùng <mark>man</mark> và <mark>--help</mark>.** Ví dụ <mark>man ls</mark>, <mark>ls --help</mark>. Trong <mark>man</mark>, gõ `/từ khóa` để tìm, `q` để thoát.
- **Ghi chép.** Mỗi lần giải được một lỗi, viết lại triệu chứng, nguyên nhân và cách sửa. Vài tháng sau đó là tài sản quý nhất của bạn.

#### Tóm tắt

- DevOps là cách làm việc mà một nhóm chịu trách nhiệm từ code tới production, và tự động hóa mọi bước lặp lại.
- Mọi công cụ DevOps đều đứng trên Linux, mạng và dòng lệnh, nên đó là thứ học đầu tiên.
- Phòng lab: một máy ảo Ubuntu 24.04 tạo bằng Multipass, nhớ chụp snapshot trước khi thử phá.
- App mẫu là một todo API Python chạy ở `127.0.0.1:8000`, sẽ được nâng cấp dần qua từng bài.

Bài tiếp theo: **Shell và hệ thống file**, những lệnh bạn sẽ gõ hàng trăm lần mỗi ngày.
