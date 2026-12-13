---
layout: post
title:  "227. AWS cho backend developer (Bài 4: App mẫu, todo API và frontend chạy bằng Docker)."
date:   2026-11-30 08:30:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, Docker, Python]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 4
---
Từ bài sau, mọi lab đều đưa một thứ gì đó lên AWS. Thứ được đưa lên là **todo app**: một API viết bằng Python và một frontend tĩnh. Bài này dựng app đó trên máy bạn, chạy bằng Docker, và giải thích vì sao nó được viết theo cách này. Mỗi chi tiết nhỏ ở đây, như biến môi trường, log ra stdout, endpoint `/health`, đều có lý do trên AWS.

> **Trong bài này**
> - Bạn sẽ làm được: thư mục `~/aws-todo` gồm API, Dockerfile, frontend và file `compose.yaml`; chạy toàn bộ app bằng một lệnh và mở được trên trình duyệt.
> - Lab: 20–30 phút, làm trên máy bạn. Chi phí: 0 đồng, chưa dùng AWS.
> - Đề thi SAA-C03: D2 (ứng dụng stateless để scale được), nền cho các bài ALB, Auto Scaling, ECS.

> **Thuật ngữ trong bài**
> - **Docker image**: một gói chứa app cùng mọi thứ nó cần để chạy (Python, thư viện, code). Build một lần, chạy ở đâu cũng giống nhau.
> - **Container**: một bản đang chạy của image.
> - **Volume**: ổ đĩa gắn vào container, dữ liệu trong đó còn lại khi container bị xoá.
> - **Health check**: một URL mà load balancer gọi định kỳ để biết app còn chạy bình thường không.
> - **CORS**: luật của trình duyệt. Trang ở domain A muốn gọi API ở domain B thì API phải cho phép.
> - **Stateless** (không giữ trạng thái): app không lưu dữ liệu nào trên máy đang chạy nó, nên có thể chạy nhiều bản, xoá bản nào cũng được.

#### 1. App gồm những gì

```
~/aws-todo/
├── api/
│   ├── app.py          # todo API, chỉ dùng thư viện chuẩn của Python
│   └── Dockerfile      # cách đóng gói API thành Docker image
├── web/
│   ├── index.html      # giao diện
│   ├── app.js          # gọi API
│   └── config.js       # địa chỉ API, đổi theo môi trường
└── compose.yaml        # chạy API + frontend bằng một lệnh
```

API có bốn endpoint:

| Method | Đường dẫn | Trả về | Dùng để |
|---|---|---|---|
| GET | `/health` | `{"status": "ok"}` | Load balancer kiểm tra app còn sống (Bài 16) |
| GET | `/api/info` | Phiên bản app và tên máy đang trả lời | Thấy load balancer chia request cho máy nào (Bài 16), thấy bản mới vừa deploy (Bài 40) |
| GET | `/api/todos` | Danh sách todo | Frontend hiển thị |
| POST | `/api/todos` | Todo vừa tạo, body gửi lên là `{"title": "..."}` | Frontend thêm việc |

Mọi endpoint của app đều bắt đầu bằng `/api/`, trừ `/health`. Lý do: ở Bài 27, CloudFront sẽ gửi `/api/*` tới API và mọi đường dẫn khác tới frontend trên S3. Có tiền tố chung thì viết luật chuyển hướng rất đơn giản.

#### 2. Năm quyết định thiết kế, và vì sao AWS cần chúng

Nếu bạn từng đọc về **12-factor app** (12 nguyên tắc cho ứng dụng chạy trên cloud), bạn sẽ nhận ra vài nguyên tắc dưới đây. Không cần nhớ tên, chỉ cần hiểu lý do.

**(1) Mọi cấu hình đọc từ biến môi trường.** Port, đường dẫn file dữ liệu, phiên bản, domain được phép gọi API đều là biến môi trường có giá trị mặc định:

```python
PORT = int(os.environ.get("PORT", "8000"))
DATA_FILE = os.environ.get("DATA_FILE", "todos.json")
APP_VERSION = os.environ.get("APP_VERSION", "dev")
CORS_ORIGIN = os.environ.get("CORS_ORIGIN", "*")
```

Lý do: cùng một Docker image sẽ chạy ở máy bạn, trên EC2, trên ECS, mỗi nơi một cấu hình. Trên AWS, biến môi trường được truyền vào từ task definition của ECS (Bài 39) hoặc cấu hình của Lambda (Bài 41). Mật khẩu database sau này cũng đi vào app theo đường này, lấy từ Secrets Manager (Bài 34). Không bao giờ ghi cứng trong code.

**(2) App lắng nghe trên `0.0.0.0`, không phải `127.0.0.1`.** `127.0.0.1` chỉ nhận kết nối từ chính máy đó. Trong container, hay trên EC2 sau load balancer, request đến từ máy khác, nên app phải lắng nghe trên mọi địa chỉ mạng (`0.0.0.0`). Đây là lỗi kinh điển: "app chạy, curl trong máy được, mà load balancer báo unhealthy".

**(3) Log ghi ra stdout, không ghi vào file.** Hàm `log_message` chỉ `print`. Docker thu stdout thành `docker logs`. Trên AWS, ECS và Lambda thu stdout gửi lên CloudWatch Logs (Bài 47). Nếu app tự ghi file log trong container, file đó mất khi container bị thay.

**(4) Có endpoint `/health` riêng, trả lời thật nhanh.** Load balancer gọi nó vài giây một lần. Nó không đọc database, không làm gì nặng, chỉ chứng minh process còn sống và nhận được request.

**(5) API trả header CORS.** Frontend sẽ nằm ở một domain (ví dụ CloudFront), API ở domain khác (ví dụ ALB). Trình duyệt chặn lời gọi khác domain trừ khi API trả header `Access-Control-Allow-Origin`. Với POST có body JSON, trình duyệt còn gửi trước một request `OPTIONS` để hỏi, gọi là *preflight*. API xử lý cả hai. Giá trị `*` (cho phép mọi domain) chỉ dùng khi học; Bài 26 sẽ đổi thành domain thật của frontend.

#### 3. Code của API

Tạo thư mục và file `api/app.py`:

```bash
mkdir -p ~/aws-todo/api ~/aws-todo/web
cd ~/aws-todo
```

<details markdown="1">
<summary>api/app.py (bấm để xem, khoảng 90 dòng)</summary>

```python
#!/usr/bin/env python3
"""todo API cho series "AWS cho backend developer". Chỉ dùng thư viện chuẩn của Python."""
import json
import os
import socket
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

# Mọi cấu hình đọc từ biến môi trường, không ghi cứng trong code.
HOST = os.environ.get("HOST", "0.0.0.0")
PORT = int(os.environ.get("PORT", "8000"))
DATA_FILE = os.environ.get("DATA_FILE", "todos.json")
APP_VERSION = os.environ.get("APP_VERSION", "dev")
CORS_ORIGIN = os.environ.get("CORS_ORIGIN", "*")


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
        self.send_header("Access-Control-Allow-Origin", CORS_ORIGIN)
        self.end_headers()
        self.wfile.write(data)

    def do_OPTIONS(self):
        # Trình duyệt hỏi trước khi gửi POST từ một domain khác (CORS preflight).
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", CORS_ORIGIN)
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self):
        if self.path == "/health":
            self.send_json(200, {"status": "ok"})
        elif self.path == "/api/info":
            self.send_json(200, {"version": APP_VERSION, "host": socket.gethostname()})
        elif self.path == "/api/todos":
            self.send_json(200, load())
        else:
            self.send_json(404, {"error": "not found"})

    def do_POST(self):
        if self.path != "/api/todos":
            return self.send_json(404, {"error": "not found"})
        length = int(self.headers.get("Content-Length", 0))
        try:
            title = json.loads(self.rfile.read(length))["title"].strip()
        except (ValueError, KeyError, TypeError, AttributeError):
            return self.send_json(400, {"error": 'body phải là JSON {"title": "..."}'})
        if not title:
            return self.send_json(400, {"error": "title không được rỗng"})
        todos = load()
        todo = {"id": len(todos) + 1, "title": title, "created_at": int(time.time())}
        todos.append(todo)
        save(todos)
        self.send_json(201, todo)

    def log_message(self, fmt, *args):
        # Log ra stdout, không ghi file: Docker và AWS sẽ thu log từ stdout.
        print(f"{self.address_string()} {fmt % args}", flush=True)


if __name__ == "__main__":
    print(f"todo API {APP_VERSION} listening on {HOST}:{PORT}, data file: {DATA_FILE}", flush=True)
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()
```
</details>

Đây là app của series [DevOps từ số 0]({{ site.baseurl }}/devops-nen-tang/), thêm endpoint `/api/info`, header CORS và tiền tố `/api/`. Dữ liệu vẫn lưu trong một file JSON. Mục 7 sẽ nói vì sao đó là vấn đề khi lên AWS.

Chạy thử trực tiếp bằng Python (cần Python 3.9 trở lên):

```bash
cd ~/aws-todo/api
python3 app.py
```
```
todo API dev listening on 0.0.0.0:8000, data file: todos.json
```

Mở terminal thứ hai và gọi thử:

```bash
curl localhost:8000/health
curl localhost:8000/api/info
curl -X POST localhost:8000/api/todos -d '{"title": "Học AWS"}'
curl localhost:8000/api/todos
curl -X POST localhost:8000/api/todos -d '{"name": "sai"}'
```
```
{"status": "ok"}
{"version": "dev", "host": "may-cua-ban.local"}
{"id": 1, "title": "Học AWS", "created_at": 1796691854}
[{"id": 1, "title": "Học AWS", "created_at": 1796691854}]
{"error": "body phải là JSON {\"title\": \"...\"}"}
```

Terminal đầu in mỗi request một dòng:

```
127.0.0.1 "GET /health HTTP/1.1" 200 -
127.0.0.1 "GET /api/info HTTP/1.1" 200 -
127.0.0.1 "POST /api/todos HTTP/1.1" 201 -
127.0.0.1 "GET /api/todos HTTP/1.1" 200 -
127.0.0.1 "POST /api/todos HTTP/1.1" 400 -
```

Thử request preflight mà trình duyệt sẽ gửi:

```bash
curl -i -X OPTIONS localhost:8000/api/todos
```
```
HTTP/1.1 204 No Content
Access-Control-Allow-Origin: *
Access-Control-Allow-Methods: GET, POST, OPTIONS
Access-Control-Allow-Headers: Content-Type
Content-Length: 0
```

Bấm **Ctrl+C** ở terminal đầu để dừng app, rồi xoá file dữ liệu thử: `rm todos.json`.

#### 4. Đóng gói API bằng Docker

Vì sao phải đóng gói? Vì từ Bài 38, API sẽ chạy trên ECS dưới dạng container. Trên EC2 (Bài 13) ta vẫn chạy bằng Python cho dễ thấy từng bước, nhưng image này là thứ sẽ đi theo bạn tới cuối series.

Tạo file `api/Dockerfile`:

```dockerfile
FROM python:3.14-slim

# Chạy bằng user thường, không chạy bằng root.
RUN useradd --create-home app
WORKDIR /app
COPY app.py .
RUN mkdir /data && chown app /data
USER app

ENV PORT=8000 DATA_FILE=/data/todos.json PYTHONUNBUFFERED=1
EXPOSE 8000
CMD ["python", "app.py"]
```

Từng dòng nghĩa là gì:

| Dòng | Nghĩa là gì | Vì sao |
|---|---|---|
| `FROM python:3.14-slim` | Bắt đầu từ image chính thức có sẵn Python 3.14, bản `slim` (bỏ bớt công cụ không cần) | Image nhỏ, kéo về nhanh, ít lỗ hổng bảo mật hơn bản đầy đủ |
| `RUN useradd --create-home app` | Tạo một user thường tên `app` | Nếu app bị khai thác, kẻ tấn công không có quyền root trong container |
| `WORKDIR /app` | Thư mục làm việc trong container | Các lệnh sau chạy trong `/app` |
| `COPY app.py .` | Chép code vào image | Image chứa code, không cần mount code từ ngoài vào |
| `RUN mkdir /data && chown app /data` | Tạo thư mục dữ liệu, giao cho user `app` | User thường cần quyền ghi file `todos.json` |
| `USER app` | Từ đây chạy bằng user `app` | Như trên |
| `ENV PORT=8000 DATA_FILE=/data/todos.json PYTHONUNBUFFERED=1` | Giá trị mặc định của biến môi trường | `PYTHONUNBUFFERED=1` để Python in log ra ngay, không giữ trong bộ đệm |
| `EXPOSE 8000` | Ghi chú rằng app dùng port 8000 | Chỉ là tài liệu, không tự mở port |
| `CMD ["python", "app.py"]` | Lệnh chạy khi container khởi động | |

Build và chạy thử riêng API:

```bash
cd ~/aws-todo
docker build -t aws-todo-api ./api
docker run --rm -p 8000:8000 -e APP_VERSION=v1 aws-todo-api
```

`-p 8000:8000` nối port 8000 của máy bạn vào port 8000 của container. `-e APP_VERSION=v1` truyền biến môi trường: không sửa code, không build lại, app đã đổi cấu hình. Bấm Ctrl+C để dừng.

#### 5. Frontend: ba file tĩnh

Frontend không có bước build, không cần Node.js. Nó là ba file mà bất kỳ web server nào, hay S3, cũng phục vụ được.

`web/config.js` chỉ có đúng một dòng cấu hình:

```javascript
// Địa chỉ của API. Mỗi môi trường (máy bạn, S3, CloudFront) sửa đúng một dòng này.
window.API_BASE = "http://localhost:8000";
```

Khi deploy lên S3 (Bài 26), bạn chỉ sửa dòng này thành địa chỉ API trên AWS.

<details markdown="1">
<summary>web/index.html</summary>

```html
<!doctype html>
<html lang="vi">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Todo</title>
  <style>
    body { font-family: system-ui, sans-serif; max-width: 520px; margin: 40px auto; padding: 0 16px; color: #0f172a; }
    form { display: flex; gap: 8px; margin-bottom: 16px; }
    input { flex: 1; padding: 8px; font-size: 16px; }
    button { padding: 8px 16px; font-size: 16px; }
    li { padding: 6px 0; border-bottom: 1px solid #e2e8f0; }
    #info { color: #64748b; font-size: 13px; }
  </style>
</head>
<body>
  <h1>Todo</h1>
  <form id="form">
    <input id="title" placeholder="Việc cần làm..." required>
    <button>Thêm</button>
  </form>
  <ul id="list"></ul>
  <p id="info"></p>
  <script src="config.js"></script>
  <script src="app.js"></script>
</body>
</html>
```
</details>

<details markdown="1">
<summary>web/app.js</summary>

```javascript
const api = (path, options) => fetch(window.API_BASE + path, options).then(r => r.json());

async function refresh() {
  const todos = await api("/api/todos");
  document.getElementById("list").innerHTML = todos
    .map(t => `<li>${t.id}. ${t.title.replace(/</g, "&lt;")}</li>`)
    .join("");
  const info = await api("/api/info");
  document.getElementById("info").textContent = `API ${info.version}, trả lời từ máy ${info.host}`;
}

document.getElementById("form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const input = document.getElementById("title");
  await api("/api/todos", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title: input.value }),
  });
  input.value = "";
  refresh();
});

refresh();
```
</details>

`app.js` gọi `GET /api/todos` để hiện danh sách, `POST /api/todos` khi bấm **Thêm**, và `GET /api/info` để hiện dòng "trả lời từ máy ..." ở cuối trang. Dòng này sẽ rất có ích ở Bài 16: bấm F5 vài lần, bạn sẽ thấy tên máy đổi qua lại khi load balancer chia request.

#### 6. Chạy cả app bằng Docker Compose

Tạo file `compose.yaml` ở thư mục gốc `~/aws-todo`:

```yaml
services:
  api:
    build: ./api
    ports:
      - "8000:8000"
    environment:
      APP_VERSION: v1
    volumes:
      - todo-data:/data
  web:
    image: nginx:1.29-alpine
    ports:
      - "8080:80"
    volumes:
      - ./web:/usr/share/nginx/html:ro

volumes:
  todo-data:
```

| Mục | Nghĩa là gì |
|---|---|
| `api.build: ./api` | Build image từ `api/Dockerfile` |
| `api.ports: "8000:8000"` | Mở API ở `localhost:8000` |
| `api.environment` | Biến môi trường truyền vào container |
| `api.volumes: todo-data:/data` | Gắn volume tên `todo-data` vào `/data`, để todo còn lại khi container bị tạo lại |
| `web.image: nginx:1.29-alpine` | Dùng Nginx làm web server cho frontend |
| `web.volumes: ./web:/usr/share/nginx/html:ro` | Cho Nginx phục vụ thư mục `web/`, chỉ đọc (`ro`) |

Chạy:

```bash
docker compose up -d --build
docker compose ps
```
```
NAME             IMAGE               COMMAND                  SERVICE   STATUS         PORTS
aws-todo-api-1   aws-todo-api        "python app.py"          api       Up 2 seconds   0.0.0.0:8000->8000/tcp
aws-todo-web-1   nginx:1.29-alpine   "/docker-entrypoint.…"   web       Up 2 seconds   0.0.0.0:8080->80/tcp
```

Mở `http://localhost:8080`, thêm vài việc:

![Trang Todo ở localhost:8080: ô nhập việc cần làm, nút Thêm, hai todo và dòng "API v1, trả lời từ máy 74ed0c135848"]({{ site.baseurl }}/assets/images/post_227/frontend-local.jpg)

Dòng cuối cho biết API phiên bản `v1`, và tên máy là `74ed0c135848`: đó là ID của container, vì mỗi container có hostname riêng.

Xem log của API:

```bash
docker compose logs api
```
```
api-1  | todo API v1 listening on 0.0.0.0:8000, data file: /data/todos.json
api-1  | 192.168.97.1 "GET /api/todos HTTP/1.1" 200 -
api-1  | 192.168.97.1 "GET /api/info HTTP/1.1" 200 -
api-1  | 192.168.97.1 "POST /api/todos HTTP/1.1" 201 -
```

Request đến từ `192.168.97.1` chứ không phải `127.0.0.1`: trình duyệt gọi vào port của máy bạn, Docker chuyển tiếp vào container qua mạng riêng của Docker. Nếu app lắng nghe `127.0.0.1` thay vì `0.0.0.0`, request này sẽ không tới được app.

#### 7. Vấn đề còn lại: dữ liệu nằm trong máy

App đang lưu todo vào file `/data/todos.json` **bên trong máy chạy nó**. Trên một VPS thì ổn. Trên AWS, ta sẽ muốn chạy **hai bản API ở hai AZ** (Bài 1 đã nói lý do). Thử giả lập hai bản bằng hai container, mỗi bản có file dữ liệu riêng:

```bash
docker run -d --rm --name api-a -p 8001:8000 aws-todo-api
docker run -d --rm --name api-b -p 8002:8000 aws-todo-api

curl -X POST localhost:8001/api/todos -d '{"title": "Ghi vào máy A"}'
curl localhost:8001/api/todos
curl localhost:8002/api/todos

docker stop api-a api-b
```
```
{"id": 1, "title": "Ghi vào máy A", "created_at": 1796691878}
[{"id": 1, "title": "Ghi vào máy A", "created_at": 1796691878}]
[]
```

Ghi vào máy A, đọc ở máy B thì không thấy. Khi có load balancer đứng trước, người dùng thêm một todo rồi bấm F5, lúc thấy lúc không, tuỳ request rơi vào máy nào. Còn nữa: khi Auto Scaling xoá một máy để thay máy mới, dữ liệu trên máy đó mất theo.

Cách sửa là làm cho app **stateless**: dữ liệu chuyển ra một chỗ dùng chung mà mọi bản API cùng đọc ghi. Bảng dưới là những thay đổi app sẽ trải qua trong series. Mỗi thay đổi nhỏ, và mỗi thay đổi có lý do:

| Đang là | Sẽ thành | Bài |
|---|---|---|
| Dữ liệu trong file JSON | RDS PostgreSQL, thử thêm DynamoDB | 28, 32 |
| File đính kèm (chưa có) | Upload thẳng lên S3 bằng presigned URL | 24 |
| Cấu hình bằng biến môi trường gõ tay | Lấy từ Parameter Store và Secrets Manager | 34 |
| Log ra stdout, xem bằng `docker logs` | Vẫn ra stdout, AWS gom về CloudWatch Logs | 47 |
| Việc nặng chạy ngay trong request | Đẩy vào SQS, worker xử lý sau | 44 |

Tạm thời, ở Phần 3 và Phần 4, ta chạy app với file JSON trên EC2 và chấp nhận vấn đề này. Bạn sẽ thấy tận mắt nó gây lỗi gì khi đặt hai máy sau load balancer, và đó là lúc RDS xuất hiện.

#### Dọn dẹp

```bash
cd ~/aws-todo
docker compose down -v
```

`-v` xoá cả volume
 `todo-data`. Bỏ `-v` nếu muốn giữ dữ liệu cho lần sau. Giữ lại thư mục `~/aws-todo`: các bài sau dùng tiếp.

#### Tóm tắt

- Todo app gồm API Python (bốn endpoint), frontend ba file tĩnh, Dockerfile và `compose.yaml`.
- Cấu hình bằng biến môi trường, lắng nghe `0.0.0.0`, log ra stdout, có `/health`, có CORS: mỗi điểm đều phục vụ một service AWS về sau.
- Docker image build một lần, chạy được ở máy bạn, EC2, ECS mà không sửa gì.
- App đang giữ dữ liệu trong máy. Muốn chạy nhiều bản sau load balancer, dữ liệu phải chuyển ra chỗ dùng chung. Series sẽ làm việc này từng bước.

#### Góc ôn thi SAA

| Đề nói | Hướng tới |
|---|---|
| "nhiều máy EC2 sau load balancer, người dùng bị đăng xuất ngẫu nhiên" | Session đang lưu trong máy. Chuyển session ra **ElastiCache** hoặc **DynamoDB** để app stateless. Sticky session của ALB (Bài 17) chỉ là cách tạm |
| "Auto Scaling terminate máy làm mất file người dùng upload" | Đừng lưu trên ổ của máy. Dùng **S3** (hoặc **EFS** nếu cần ổ chia sẻ dạng file) |
| "load balancer báo target unhealthy dù app vẫn chạy" | Kiểm tra đường dẫn health check, port, Security Group, và app có lắng nghe đúng địa chỉ không |
| "tách cấu hình khỏi code, không lưu mật khẩu trong code" | **Parameter Store**, **Secrets Manager**, truyền vào qua biến môi trường |

#### Câu hỏi ôn tập

**Câu 1.** Một API chạy trên 3 máy EC2 sau load balancer. Người dùng phàn nàn rằng giỏ hàng lúc có lúc mất khi tải lại trang. API đang lưu giỏ hàng trong bộ nhớ của process. Cách sửa nào tốt nhất về lâu dài?

- A. Bật sticky session trên load balancer.
- B. Giảm xuống còn 1 máy EC2.
- C. Lưu giỏ hàng vào một kho dùng chung như ElastiCache hoặc DynamoDB.
- D. Tăng kích thước máy EC2.

<details markdown="1">
<summary>Đáp án</summary>

**C.** Vấn đề là app không stateless. Kho dùng chung làm mọi máy thấy cùng dữ liệu, và máy nào bị thay cũng không mất gì. A chữa triệu chứng: khi máy đó bị xoá, giỏ hàng vẫn mất, và tải chia không đều. B bỏ mất khả năng chịu lỗi. D không liên quan.
</details>

**Câu 2.** App trong container chạy bình thường, `curl localhost:8000/health` từ bên trong container trả về 200, nhưng gọi từ ngoài container thì không kết nối được. Nguyên nhân có khả năng nhất?

- A. Dockerfile thiếu dòng `EXPOSE 8000`.
- B. App lắng nghe trên `127.0.0.1` thay vì `0.0.0.0`.
- C. Image dùng bản `slim` của Python.
- D. App ghi log ra stdout.

<details markdown="1">
<summary>Đáp án</summary>

**B.** `127.0.0.1` chỉ nhận kết nối từ chính container. A sai vì `EXPOSE` chỉ là ghi chú, không ảnh hưởng kết nối; port được mở bằng `-p` hoặc `ports:`. C và D không liên quan.
</details>

**Câu 3.** Một team muốn cùng một Docker image chạy ở môi trường dev, staging và production, mỗi nơi kết nối một database khác nhau. Cách nào đúng?

- A. Build ba image khác nhau, mỗi image ghi cứng địa chỉ database của một môi trường.
- B. Đọc địa chỉ database từ biến môi trường, mỗi môi trường truyền vào giá trị riêng.
- C. Đặt địa chỉ của cả ba database trong code, chọn bằng `if`.
- D. Sửa file cấu hình bên trong container sau khi nó chạy.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Một image, nhiều cấu hình, truyền vào lúc chạy. A làm bản chạy ở production khác bản đã test ở staging. C lộ thông tin mọi môi trường trong code. D mất ngay khi container bị thay.
</details>

**Câu 4.** Vì sao endpoint health check nên trả lời nhanh và không truy vấn database nặng?

- A. Vì load balancer chỉ gửi GET.
- B. Vì load balancer gọi nó rất thường xuyên; nếu nó chậm hoặc phụ thuộc database, một sự cố nhỏ ở database có thể khiến mọi máy bị đánh dấu unhealthy cùng lúc.
- C. Vì health check không được trả JSON.
- D. Vì health check chỉ chạy một lần khi máy khởi động.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Health check được gọi vài giây một lần trên mỗi máy. Nếu nó kéo theo database, database chậm một chút là cả cụm máy bị coi là hỏng và bị gỡ khỏi load balancer. D sai: health check chạy liên tục suốt thời gian máy hoạt động.
</details>

**Câu 5.** Frontend ở `https://app.example.com` gọi `POST https://api.example.com/api/todos` với body JSON. Trình duyệt báo lỗi CORS. API cần làm gì?

- A. Đổi sang dùng GET.
- B. Trả header `Access-Control-Allow-Origin` cho domain của frontend, và xử lý request `OPTIONS` (preflight).
- C. Bật HTTPS cho API.
- D. Đặt API và frontend lên cùng một máy chủ.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Khác domain nên trình duyệt áp dụng CORS, và POST kèm JSON sẽ có preflight `OPTIONS`. A sai cách và không đúng nghĩa REST. C không liên quan, cả hai đã HTTPS. D không cần thiết: điều quan trọng là domain, không phải máy chủ. Bài 27 có một cách khác: cho cả frontend và API dùng chung domain qua CloudFront, khi đó không còn CORS.
</details>

Bài tiếp theo bắt đầu với IAM: ai được làm gì trên tài khoản AWS của bạn.
