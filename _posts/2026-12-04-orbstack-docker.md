---
layout: post
title:  "263. OrbStack & Docker cheatsheet."
date:   2026-12-04 14:00:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [Docker, Cheatsheet]
image: assets/images/post_263/orbstack-docker.png
---
Trên Mac, Docker Desktop chạy được nhưng khá nặng: ngốn RAM, khởi động chậm, chia sẻ file chậm. **OrbStack** là một lựa chọn thay thế nhẹ hơn hẳn. Vẫn là lệnh <mark>docker</mark>, <mark>docker compose</mark>, Dockerfile như cũ, chỉ thay phần chạy bên dưới. Bài này ghi lại cách cài, test thử OrbStack và một số lệnh Docker hay dùng, coi như bản cập nhật của bài [Docker cheatsheet]({{ site.baseurl }}/docker-cheatsheet/) từ năm 2020.

#### Version sử dụng
- macOS 26 trên Apple Silicon
- OrbStack 2.2

#### Cài đặt
Cài bằng Homebrew rồi mở app lần đầu.
```sh
brew install --cask orbstack
open -a OrbStack
```
Ở lần mở đầu tiên:
- Chọn **Docker** (sau này vẫn tạo được máy ảo Linux).
- OrbStack có thể hỏi mật khẩu admin để cài helper.
- Nếu macOS hiện popup *"A software update is required… Rosetta"* thì cứ chọn **Install**, rồi thoát hẳn OrbStack và mở lại.

**Rosetta để làm gì?** Phần lớn image phổ biến (nginx, postgres, ruby, node…) có bản <mark>arm64</mark> nên chạy thẳng trên chip Apple. Rosetta chỉ cần khi gặp image chỉ có bản Intel (<mark>linux/amd64</mark>). Không có Rosetta thì OrbStack phải giả lập bằng QEMU, chậm hơn rất nhiều. Lỡ bấm "Not now" thì cài lại bằng lệnh:
```sh
softwareupdate --install-rosetta --agree-to-license
```

OrbStack tự thêm <mark>docker</mark>, <mark>docker compose</mark>, <mark>orb</mark> vào PATH. Mở tab terminal mới rồi kiểm tra, context đang dùng (có dấu <mark>*</mark>) phải là <mark>orbstack</mark>.
```sh
docker version
docker context ls
```

#### Test thử
**1. Hello world**
```sh
docker run --rm hello-world
```
Thấy dòng *"Hello from Docker!"* là chạy được.

**2. Image Intel qua Rosetta**
```sh
docker run --rm --platform linux/amd64 alpine uname -m
# x86_64
```

**3. Web server với domain .orb.local**

OrbStack tự tạo domain theo tên container, không cần map port.
```sh
docker run -d --name web nginx
# mở http://web.orb.local
```
Cách cũ với <mark>-p</mark> vẫn dùng được:
```sh
docker run -d --name web2 -p 8080:80 nginx
# mở http://localhost:8080

docker rm -f web web2
```

**4. Docker Compose**

Tạo file <mark>compose.yaml</mark>:
```yaml
services:
  db:
    image: postgres:17
    environment:
      POSTGRES_PASSWORD: dev
  adminer:
    image: adminer
    depends_on: [db]
```
```sh
docker compose up -d
# mở http://adminer.orb.local, đăng nhập: server db, user postgres, password dev

docker compose down -v
```
Nếu domain không đúng như trên thì xem trong mục **Containers** của app OrbStack.

**5. Máy ảo Linux**

Đây là tính năng riêng của OrbStack: tạo máy ảo Linux chỉ mất vài giây, thư mục home trên Mac được mount sẵn.
```sh
orb create ubuntu dev     # tạo máy ảo tên dev
orb -m dev uname -a       # chạy một lệnh trong máy ảo
orb -m dev                # vào shell
orb list                  # liệt kê máy ảo
orb delete dev            # xóa
```

Lúc không có container nào chạy, OrbStack gần như không tốn tài nguyên. Giới hạn RAM/CPU và việc tự khởi động cùng máy nằm trong **OrbStack → Settings**. Lưu ý OrbStack miễn phí cho cá nhân, còn dùng cho công việc thương mại thì cần mua license.

#### Docker cheatsheet
Các lệnh dưới đây là lệnh Docker chuẩn, chạy được trên cả OrbStack, Docker Desktop, Colima.

{% raw %}
**Image**
```sh
docker images                         # liệt kê image
docker pull postgres:17               # tải image
docker rmi postgres:17                # xóa image
docker image history nginx            # xem các layer
docker tag myapp:latest myapp:1.0     # gắn thêm tag
docker image inspect nginx --format '{{.Architecture}}'   # arm64 hay amd64
```

**Chạy container**
```sh
docker run -d --name web -p 8080:80 nginx        # chạy nền, map port
docker run --rm -it ubuntu bash                  # chạy tạm, xong tự xóa
docker run -d -e KEY=value --env-file .env app   # truyền biến môi trường
docker run -d -v $(pwd):/app -w /app ruby:3.4 ruby app.rb   # mount thư mục hiện tại
docker run -d --restart unless-stopped nginx     # tự chạy lại khi Docker khởi động
docker run --platform linux/amd64 image          # ép chạy bản Intel
```

**Quản lý container**
```sh
docker ps                    # container đang chạy
docker ps -a                 # tất cả, kể cả đã dừng
docker stop web              # dừng
docker start web             # chạy lại
docker restart web
docker rm -f web             # xóa (kể cả đang chạy)
docker rename web web-old
```

**Debug**
```sh
docker logs -f --tail 100 web         # xem log, theo dõi liên tục
docker exec -it web sh                # vào shell (image không có bash thì dùng sh)
docker exec web cat /etc/nginx/nginx.conf
docker cp web:/etc/nginx/nginx.conf . # copy file từ container ra
docker cp ./index.html web:/usr/share/nginx/html/
docker stats                          # CPU/RAM từng container
docker top web                        # process trong container
docker inspect web                    # toàn bộ cấu hình dạng JSON
docker inspect -f '{{.State.Status}} {{.NetworkSettings.IPAddress}}' web
docker port web                       # port đang map
```

**Volume & network**
```sh
docker volume ls
docker volume create pgdata
docker run -d -v pgdata:/var/lib/postgresql/data postgres:17
docker volume rm pgdata

docker network ls
docker network create mynet
docker run -d --name db --network mynet postgres:17
docker run --rm --network mynet alpine ping db   # gọi nhau bằng tên container
```

**Build**
```sh
docker build -t myapp .
docker build -t myapp -f docker/Dockerfile .
docker build --no-cache -t myapp .
docker build --build-arg RUBY_VERSION=3.4 -t myapp .

# build image chạy được trên cả chip Intel và ARM (cần push lên registry)
docker buildx build --platform linux/amd64,linux/arm64 -t user/myapp:1.0 --push .
```

**Docker Compose**
```sh
docker compose up -d                 # chạy nền
docker compose up -d --build         # build lại rồi chạy
docker compose ps
docker compose logs -f web
docker compose exec web sh
docker compose run --rm web rails db:migrate   # chạy lệnh một lần
docker compose restart web
docker compose stop                  # dừng, giữ container
docker compose down                  # dừng và xóa container, network
docker compose down -v               # xóa luôn volume (mất data!)
docker compose config                # xem file compose sau khi ghép biến
```

**Registry**
```sh
docker login
docker tag myapp user/myapp:1.0
docker push user/myapp:1.0
```

**Dọn dẹp**
```sh
docker system df                 # xem Docker đang chiếm bao nhiêu dung lượng
docker container prune           # xóa container đã dừng
docker image prune               # xóa image không có tag (dangling)
docker image prune -a            # xóa mọi image không được container nào dùng
docker volume prune              # xóa volume không dùng
docker builder prune             # xóa cache build
docker system prune -a --volumes # xóa tất cả những thứ trên (cẩn thận!)
```

#### Vài mẹo
- Phím tắt thoát khỏi container (khi vào bằng <mark>docker run -it</mark> hoặc <mark>docker attach</mark>) mà vẫn giữ container chạy: <mark>Ctrl+P</mark> rồi <mark>Ctrl+Q</mark>.
- Hầu hết lệnh nhận được vài ký tự đầu của container ID thay vì cả ID: <mark>docker logs 3f2</mark>.
- Định dạng lại output của <mark>docker ps</mark> cho gọn:
```sh
docker ps --format 'table {{.Names}}\t{{.Image}}\t{{.Status}}\t{{.Ports}}'
```
- Ưu tiên dùng image có bản <mark>arm64</mark> (hoặc multi-arch). Apple đã thông báo sẽ thu hẹp Rosetta sau macOS 27, nên về lâu dài không nên phụ thuộc vào image chỉ có bản Intel.
- Gỡ OrbStack: <mark>brew uninstall --cask --zap orbstack</mark>.
{% endraw %}
