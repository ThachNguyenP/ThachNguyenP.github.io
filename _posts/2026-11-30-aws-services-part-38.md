---
layout: post
title:  "261. AWS cho backend developer (Bài 38: Amazon ECR: kho image riêng, build và push image của todo API, quét lỗ hổng, lifecycle policy)."
date:   2026-11-30 14:10:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, ECR, Docker, Inspector, Container, Terraform]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 38
---
Ở Bài 4, todo API đã được đóng gói thành Docker image và chạy bằng Docker Compose trên máy cá nhân. Từ Bài 12 tới Bài 37, API chạy trực tiếp trên máy EC2: user data tải code về, cài Python, chạy bằng systemd. Cách đó dùng được, nhưng mỗi lần deploy là mỗi máy tự cài lại, và máy chạy production có thể khác máy bạn thử ở vài gói phần mềm.

Phần 8 của series chuyển todo API sang container: image được build một lần, đẩy lên một kho, rồi mọi nơi (máy bạn, máy CI, ECS) đều chạy đúng image đó. Kho image riêng của AWS là **Amazon ECR** (Elastic Container Registry). Bài này tạo repository trên ECR, build image cho kiến trúc ARM, đẩy lên, xem ECR lưu image thế nào, quét lỗ hổng, và giữ kho gọn bằng lifecycle policy. Bài 39 và 40 chạy image này trên ECS Fargate.

> **Trong bài này**
> - **Bạn sẽ làm được:** tạo repository ECR bằng console và Terraform, hiểu từng tham số; build image ARM64 cho todo API; đăng nhập Docker vào ECR và push image; đọc image index, manifest và digest; chặn việc ghi đè tag bằng tag immutability; quét lỗ hổng bằng basic scanning và Amazon Inspector; dọn image cũ bằng lifecycle policy; biết cách chia sẻ image cho account khác, sang region khác và kéo image từ Docker Hub qua ECR.
> - **Thời gian:** khoảng 1 giờ.
> - **Chi phí:** lưu trữ 0,10 USD mỗi GB mỗi tháng; image của bài khoảng 70 MB sau khi nén. Truyền dữ liệu trong cùng region không tính tiền. Basic scanning miễn phí. Inspector có 15 ngày dùng thử cho ECR, sau đó tính theo số image được quét. Cả bài gần như 0 USD.
> - **Cần có:** Docker trên máy (Docker Desktop, OrbStack, Colima hoặc Docker Engine trên Linux), AWS CLI đã đăng nhập, code todo API của Bài 36.
> - **Đề thi SAA-C03:** thuộc D1 (bảo mật) và D2 (kiến trúc). Đề hay hỏi: nơi lưu image cho ECS, EKS, Lambda; quyền kéo image; chia sẻ image cho account khác; quét lỗ hổng image; giảm chi phí lưu image.

> **Thuật ngữ trong bài**
> - **Registry**: dịch vụ lưu image. Mỗi account có một private registry ở mỗi region, địa chỉ dạng `<account>.dkr.ecr.<region>.amazonaws.com`.
> - **Repository**: một "thư mục" trong registry chứa các phiên bản của cùng một image, ví dụ `todo-api`.
> - **Tag**: tên dễ đọc gắn vào một image, ví dụ `v6`. Một image có thể có nhiều tag.
> - **Digest**: mã SHA-256 của nội dung manifest, ví dụ `sha256:904f…`. Digest không đổi được: nội dung khác thì digest khác.
> - **Manifest**: file JSON mô tả một image: danh sách layer và file cấu hình. **Image index** (hay manifest list): file JSON trỏ tới nhiều manifest, mỗi manifest cho một kiến trúc (amd64, arm64) hoặc là một attestation.
> - **Layer**: một lớp thay đổi của filesystem, tương ứng với một lệnh trong Dockerfile. Layer giống nhau giữa các image chỉ lưu và tải một lần.
> - **CVE** (Common Vulnerabilities and Exposures): mã định danh công khai của một lỗ hổng phần mềm, ví dụ `CVE-2021-44228` là Log4Shell.

#### 1. ECR là gì, và vì sao không dùng Docker Hub

Docker Hub là registry công khai quen thuộc, nơi có image `python:3.14-slim` mà Dockerfile của ta dựa vào. Bạn hoàn toàn có thể đẩy image riêng lên Docker Hub, nhưng khi app chạy trên AWS, ECR có vài lợi thế rõ ràng:

- **Quyền bằng IAM.** Ai được push, ai được pull, kiểm soát bằng IAM policy và repository policy như mọi tài nguyên AWS khác. ECS, EKS, Lambda, App Runner kéo image bằng IAM role, không cần lưu mật khẩu registry ở đâu cả.
- **Gần nơi chạy.** Image nằm trong cùng region với ECS; kéo image trong cùng region không tính phí truyền dữ liệu, và đi được qua VPC endpoint mà không cần Internet (Bài 40).
- **Không bị giới hạn kéo.** Docker Hub giới hạn số lần pull cho người dùng ẩn danh và tài khoản miễn phí. Một Auto Scaling group thêm 20 task cùng lúc có thể chạm giới hạn đó.
- **Tích hợp sẵn** quét lỗ hổng (Inspector), lifecycle policy, replication sang region hoặc account khác, mã hoá bằng KMS, CloudTrail ghi lại mọi lần push và pull.

ECR có hai loại: **private** (bài này) và **ECR Public** (`public.ecr.aws`, giống Docker Hub, dùng để phát hành image cho mọi người). AWS phát hành nhiều image chính thức qua ECR Public, ví dụ `public.ecr.aws/docker/library/python` là bản sao của image chính thức trên Docker Hub.

#### 2. Tạo repository trên console

Mở **Amazon ECR → Private registry → Repositories → Create repository**. Phần đầu của form:

![Tên repository và tag mutability](/assets/images/post_261/console-01-create.jpg)

Phần dưới là mã hoá. Lưu ý dòng cảnh báo màu vàng: cấu hình mã hoá không đổi được sau khi tạo repository.

![Cấu hình mã hoá của repository](/assets/images/post_261/console-02-encryption.jpg)

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| Repository name | Tên repository, nằm sau địa chỉ registry. Có thể có namespace dạng `team/app` | `todo-api` | Nhiều team chung account: thêm namespace (`backend/todo-api`) để cấp quyền theo tiền tố bằng IAM |
| Image tag mutability | **Mutable**: push tag đã có sẽ ghi đè, tag trỏ sang image mới. **Immutable**: tag đã có thì không push đè được | Immutable | Mutable khi bạn cần tag trôi như `latest`, `staging`. Có thể kết hợp: Immutable cho mọi tag, trừ những tag khớp **tag exclusion filter** (hoặc ngược lại) |
| Encryption | **AES-256**: khoá do ECR quản lý, miễn phí. **AWS KMS**: khoá KMS (managed hoặc customer managed), có thêm phí KMS | AES-256 | Cần kiểm soát ai giải mã được và ghi lại mọi lần dùng khoá (Bài 35). Chỉ chọn được lúc tạo |
| Image scanning settings | Cấu hình quét cũ ở mức từng repository, console đánh dấu là *deprecated* | Bỏ qua | Quét được cấu hình ở mức registry (mục 7) |

Tôi không bấm **Create** ở đây mà tạo repository bằng Terraform, để cấu hình nằm trong code cùng với phần hạ tầng còn lại.

#### 3. Terraform

Stack mới `infra/ecr` có ba tài nguyên: repository, lifecycle policy và cấu hình quét của registry.

```hcl
# Bài 38: repository chứa image của todo API.
resource "aws_ecr_repository" "todo_api" {
  name = "todo-api"

  # Một tag (v6, v7...) chỉ trỏ tới đúng một image, không ghi đè được.
  image_tag_mutability = "IMMUTABLE"

  encryption_configuration {
    encryption_type = "AES256"
  }

  # Lab: cho phép terraform destroy xoá repository còn image bên trong.
  force_delete = true
}

# Dọn image cũ để không trả tiền lưu trữ cho image không còn dùng.
resource "aws_ecr_lifecycle_policy" "todo_api" {
  repository = aws_ecr_repository.todo_api.name

  policy = jsonencode({
    rules = [
      {
        rulePriority = 1
        description  = "Xoá image không có tag sau 1 ngày"
        selection = {
          tagStatus   = "untagged"
          countType   = "sinceImagePushed"
          countUnit   = "days"
          countNumber = 1
        }
        action = { type = "expire" }
      },
      {
        rulePriority = 2
        description  = "Chỉ giữ ${var.keep_images} image phiên bản mới nhất"
        selection = {
          tagStatus      = "tagged"
          tagPatternList = ["v*"]
          countType      = "imageCountMoreThan"
          countNumber    = var.keep_images
        }
        action = { type = "expire" }
      }
    ]
  })
}

# Quét lỗ hổng: cấu hình ở mức registry (cả account trong region), không ở từng repository.
# BASIC: quét khi push, miễn phí. ENHANCED: giao cho Amazon Inspector, quét liên tục, tính tiền.
resource "aws_ecr_registry_scanning_configuration" "this" {
  scan_type = var.scan_type

  rule {
    scan_frequency = var.scan_type == "ENHANCED" ? "CONTINUOUS_SCAN" : "SCAN_ON_PUSH"
    repository_filter {
      filter      = "todo-*"
      filter_type = "WILDCARD"
    }
  }
}
```

`scan_type` là biến, mặc định `BASIC`; mục 7 đổi sang `ENHANCED`. `keep_images` mặc định 5.

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| `image_tag_mutability` | Như trên console. Thêm `IMMUTABLE_WITH_EXCLUSION` và `MUTABLE_WITH_EXCLUSION` khi dùng exclusion filter | `IMMUTABLE` | Xem bảng ở mục 2 |
| `encryption_configuration` | Loại mã hoá, `AES256` hoặc `KMS` (kèm `kms_key`) | `AES256` | Như trên. Đổi giá trị này làm Terraform xoá và tạo lại repository |
| `force_delete` | Cho phép xoá repository còn image | `true` | Production: `false`, để lỡ tay `destroy` không mất hết image |
| Lifecycle `tagStatus` | Rule áp cho image có tag (`tagged`), không tag (`untagged`) hay mọi image (`any`) | Rule 1 `untagged`, rule 2 `tagged` | Rule `any` phải có priority cao nhất (xét sau cùng) |
| Lifecycle `tagPatternList` | Chỉ áp rule cho tag khớp mẫu (có `*`) | `v*` | Tách rule cho `release-*` và `dev-*` với số lượng giữ khác nhau |
| Lifecycle `countType` | `imageCountMoreThan`: giữ N image mới nhất. `sinceImagePushed`: xoá image push quá N ngày. `sinceImagePulled`: xoá image không ai kéo trong N ngày | Untagged: 1 ngày sau push. Tagged: giữ 5 | Image cũ vẫn cần để rollback nhưng ít dùng: action `transition` sang lớp lưu trữ `archive` thay vì `expire` |
| `scan_type` | `BASIC`: quét lỗ hổng hệ điều hành, miễn phí. `ENHANCED`: giao cho Amazon Inspector | `BASIC` rồi `ENHANCED` | Production cần quét cả thư viện của ngôn ngữ (pip, npm, Maven) và quét lại khi có CVE mới: `ENHANCED` |
| `scan_frequency` | `SCAN_ON_PUSH`, `CONTINUOUS_SCAN` (chỉ ENHANCED) hoặc `MANUAL` | Theo `scan_type` | |
| `repository_filter` | Repository nào áp rule quét | `todo-*` | `*` cho mọi repository |

```text
$ terraform -chdir=infra/ecr apply
...
aws_ecr_registry_scanning_configuration.this: Creation complete after 0s [id=111122223333]
aws_ecr_repository.todo_api: Creation complete after 0s [id=todo-api]
aws_ecr_lifecycle_policy.todo_api: Creation complete after 0s [id=todo-api]
Apply complete! Resources: 3 added, 0 changed, 0 destroyed.
repository_url = "111122223333.dkr.ecr.ap-southeast-1.amazonaws.com/todo-api"
```

`repository_url` là địa chỉ đầy đủ để tag và push image. Trong các lệnh sau, tôi đặt nó vào biến `$REGISTRY` (phần trước dấu `/`).

#### 4. Build image cho todo API

##### 4.1. Dockerfile

Dockerfile của Bài 4 chỉ cần thư viện chuẩn của Python vì khi đó dữ liệu nằm trong file JSON. Từ Bài 32, todo API đọc cấu hình từ Parameter Store và lưu dữ liệu trong DynamoDB qua boto3, nên image cần thêm boto3. File `api/Dockerfile`:

```dockerfile
# Bài 38: image của todo API để đẩy lên ECR và chạy trên ECS (Bài 39–40).
# Khác bản Bài 4: thêm boto3 (DynamoDB, Parameter Store) và ghi phiên bản vào image.
FROM python:3.14-slim

# boto3 cài bằng pip, khoá phiên bản để build lại ra cùng kết quả
RUN pip install --no-cache-dir boto3==1.44.23

# Chạy bằng user thường, không chạy bằng root.
RUN useradd --create-home app
WORKDIR /app
COPY app.py .
RUN mkdir /data && chown app /data
USER app

ARG APP_VERSION=dev
ENV PORT=8000 DATA_FILE=/data/todos.json PYTHONUNBUFFERED=1 APP_VERSION=${APP_VERSION}
EXPOSE 8000
CMD ["python", "app.py"]
```

So với Bài 4 có hai thay đổi:

| Dòng | Nghĩa là gì | Vì sao |
|---|---|---|
| `RUN pip install --no-cache-dir boto3==1.44.23` | Cài boto3 đúng một phiên bản | Khoá phiên bản để build hôm nay và build tháng sau ra cùng thư viện. `--no-cache-dir` không giữ cache của pip trong image. Dòng này đặt trước `COPY app.py` để khi chỉ sửa code, Docker dùng lại layer đã có boto3 |
| `ARG APP_VERSION=dev` và `ENV ... APP_VERSION=${APP_VERSION}` | Nhận phiên bản lúc build (`--build-arg`) và ghi thành biến môi trường | Todo API trả `APP_VERSION` trong `/api/info`; gọi API là biết đang chạy image nào |

##### 4.2. Build cho ARM64

Máy EC2 của series dùng Graviton (`t4g`), và Bài 39 chạy task Fargate trên ARM64 vì rẻ hơn x86 khoảng 20% với cùng cấu hình. Image phải được build cho đúng kiến trúc: image `amd64` không chạy trên máy `arm64` và ngược lại. Nếu tag trỏ tới một image index không có manifest cho kiến trúc của máy, việc kéo image thất bại ngay (Bài 39 có ví dụ thật); nếu là image một kiến trúc không có index, image kéo về được nhưng container dừng ngay với lỗi `exec format error`. Máy tôi dùng là Mac chip Apple, vốn là ARM64, nên build rất nhanh. Trên máy Intel hay máy CI x86, Docker dùng giả lập QEMU để build ARM64, chậm hơn nhiều nhưng vẫn ra đúng image.

```text
$ docker build --platform linux/arm64 --build-arg APP_VERSION=v6 -t todo-api:v6 .
...
#4 [1/6] FROM docker.io/library/python:3.14-slim@sha256:f57c4c23b985...
#6 [2/6] RUN pip install --no-cache-dir boto3==1.44.23
#6 DONE 3.5s
...
#11 naming to docker.io/library/todo-api:v6 done

$ docker images todo-api --format '{{.Repository}}:{{.Tag}} {{.Size}}'
todo-api:v6 270MB
```

`--platform linux/arm64` ghi rõ kiến trúc thay vì phụ thuộc vào máy đang build. Chạy thử trước khi đẩy lên. Không có biến môi trường AWS nào nên API dùng file JSON và tắt đăng nhập như ở Bài 4:

```text
$ docker run -d --name todo-v6 -p 8001:8000 todo-api:v6
$ curl -s localhost:8001/api/info
{"version": "v6", "host": "4ec32f343f4f", "attachments": false, "storage": "file", "auth": "off", "config": {"source": "env", "loaded_at": null, "notice": null}}
$ curl -s -X POST -d '{"title":"thử container"}' localhost:8001/api/todos
{"id": 1, "title": "thử container", "created_at": 1797230535}
$ docker logs todo-v6
todo API v6 listening on 0.0.0.0:8000, storage: file /data/todos.json, attachments bucket: -, config: env, auth: off
192.168.215.1 "GET /api/info HTTP/1.1" 200 -
192.168.215.1 "POST /api/todos HTTP/1.1" 201 -
```

#### 5. Push image lên ECR

##### 5.1. Đăng nhập và push

Docker không biết IAM. Để Docker push được, `aws ecr get-login-password` đổi credentials IAM hiện tại thành một **authorization token** của ECR, có hiệu lực 12 giờ, rồi đưa cho `docker login` qua stdin để token không hiện trên màn hình và không nằm trong lịch sử shell. Tên user luôn là `AWS`. Sau đó gắn thêm tag mang địa chỉ repository cho image và push:

```text
$ aws ecr get-login-password | docker login --username AWS --password-stdin $REGISTRY
Login Succeeded
$ docker tag todo-api:v6 $REGISTRY/todo-api:v6
$ docker push $REGISTRY/todo-api:v6
The push refers to repository [111122223333.dkr.ecr.ap-southeast-1.amazonaws.com/todo-api]
44136fa355b3: Pushed
0e7aa289e4b7: Pushed
17578a6f8b68: Pushed
12db2f21086e: Pushed
800e0d319fba: Pushed
dd0fbb6e67d3: Pushed
d6dbd30bf612: Pushed
ad0c6fcb3564: Pushed
1fd18b97e74b: Pushed
48fb00926fe4: Pushed
6b9215204837: Pushed
v6: digest: sha256:904f2e7899ad42260e676ab47be9e0e8c3eb289f63a1d39739ed4744fccb9f39 size: 856
```

Mỗi dòng `Pushed` là một layer. Layer của `python:3.14-slim` chiếm phần lớn; lần push sau, các layer đã có trên ECR được bỏ qua (`Layer already exists`) và chỉ layer chứa `app.py` được gửi lên. Dòng cuối là digest của thứ vừa push.

Quyền IAM cần cho từng việc:

| Việc | Action IAM | Managed policy có sẵn |
|---|---|---|
| Lấy token đăng nhập | `ecr:GetAuthorizationToken` (Resource `*`) | Có trong mọi policy bên dưới |
| Pull | `ecr:BatchGetImage`, `ecr:GetDownloadUrlForLayer`, `ecr:BatchCheckLayerAvailability` | `AmazonEC2ContainerRegistryPullOnly`, `AmazonEC2ContainerRegistryReadOnly` |
| Push | Thêm `ecr:InitiateLayerUpload`, `ecr:UploadLayerPart`, `ecr:CompleteLayerUpload`, `ecr:PutImage` | `AmazonEC2ContainerRegistryPowerUser` |

ECS không dùng `docker login`: **task execution role** (Bài 39) có quyền pull, và ECS agent tự lấy token. Máy CI (Bài 49) dùng role có quyền push, giới hạn `Resource` vào ARN của đúng repository.

##### 5.2. ECR lưu gì: image index, manifest, attestation

```text
$ aws ecr describe-images --repository-name todo-api --output table \
    --query "imageDetails[].{Tags:join(\`,\`,imageTags||[\`-\`]),Type:artifactMediaType||imageManifestMediaType,MB:imageSizeInBytes,Digest:imageDigest}"
-----------------------------------------------------------------------------------------------------------------------------------------------
|                                                               DescribeImages                                                                |
+--------------------------------------------------------------------------+-----------+-------+----------------------------------------------+
|                                  Digest                                  |    MB     | Tags  |                    Type                      |
+--------------------------------------------------------------------------+-----------+-------+----------------------------------------------+
|  sha256:0edab35c9835ccde78077f36d882412cae6ca4012cca3b68777235fc18f63850 |  66641326 |  -    |  application/vnd.oci.image.manifest.v1+json  |
|  sha256:7c69cc111daef83abe4e97561308730eb7cef7c03887713303aebabb33c4514f |  1605     |  -    |  application/vnd.oci.image.manifest.v1+json  |
|  sha256:904f2e7899ad42260e676ab47be9e0e8c3eb289f63a1d39739ed4744fccb9f39 |  66641326 |  v6   |  application/vnd.oci.image.index.v1+json     |
+--------------------------------------------------------------------------+-----------+-------+----------------------------------------------+
```

Push một tag nhưng repository có ba mục. Docker bản mới (BuildKit) mặc định đẩy lên một **image index** trỏ tới hai manifest:

```text
$ docker buildx imagetools inspect $REGISTRY/todo-api:v6
Name:      111122223333.dkr.ecr.ap-southeast-1.amazonaws.com/todo-api:v6
MediaType: application/vnd.oci.image.index.v1+json
Digest:    sha256:904f2e7899ad42260e676ab47be9e0e8c3eb289f63a1d39739ed4744fccb9f39
           
Manifests: 
  Name:        111122223333.dkr.ecr.ap-southeast-1.amazonaws.com/todo-api:v6@sha256:0edab35c9835ccde78077f36d882412cae6ca4012cca3b68777235fc18f63850
  MediaType:   application/vnd.oci.image.manifest.v1+json
  Platform:    linux/arm64
               
  Name:        111122223333.dkr.ecr.ap-southeast-1.amazonaws.com/todo-api:v6@sha256:7c69cc111daef83abe4e97561308730eb7cef7c03887713303aebabb33c4514f
  MediaType:   application/vnd.oci.image.manifest.v1+json
  Platform:    unknown/unknown
  Annotations: 
    vnd.docker.reference.digest: sha256:0edab35c9835ccde78077f36d882412cae6ca4012cca3b68777235fc18f63850
    vnd.docker.reference.type:   attestation-manifest
```

- Tag `v6` gắn vào **image index** (`sha256:904f…`), một file JSON nhỏ liệt kê các manifest bên trong.
- Manifest `linux/arm64` (`sha256:0eda…`) là image thật: danh sách layer và cấu hình. Cột `MB` là kích thước đã nén, khoảng 67 MB, nhỏ hơn nhiều so với 270 MB lúc giải nén trên máy.
- Manifest `unknown/unknown` (`sha256:7c69…`) là **attestation**: thông tin về cách image được build (provenance), không chạy được. Console ghi loại của nó là *Other*.

Khi ECS hay `docker pull` kéo tag `v6`, nó đọc index rồi chọn manifest khớp kiến trúc của máy. Nếu build nhiều kiến trúc một lần (`--platform linux/amd64,linux/arm64`), index có thêm manifest `linux/amd64` và cùng một tag chạy được ở cả hai loại máy. Trên console, mỗi lần push hiện ba dòng như vậy:

![Danh sách image trong repository todo-api](/assets/images/post_261/console-03-images.jpg)

Hai manifest con không có tag, nhưng lifecycle rule "xoá image không tag sau 1 ngày" không xoá chúng: theo tài liệu của ECR, image được một image index tham chiếu thì không bị expire khi index đó còn. Kéo lại image từ ECR để chắc chắn mọi thứ đúng:

```text
$ docker pull $REGISTRY/todo-api:v6 | tail -2
Status: Downloaded newer image for 111122223333.dkr.ecr.ap-southeast-1.amazonaws.com/todo-api:v6
111122223333.dkr.ecr.ap-southeast-1.amazonaws.com/todo-api:v6
$ docker image inspect $REGISTRY/todo-api:v6 --format "{{.Os}}/{{.Architecture}} {{.Config.User}} {{.Config.Env}}"
linux/arm64 app [PATH=/usr/local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin LANG=C.UTF-8 PYTHON_VERSION=3.14.10 PYTHON_SHA256=de414a57119abef52784d8993e341d53aed635fc2b05c2607d9f98a2c5b72032 PORT=8000 DATA_FILE=/data/todos.json PYTHONUNBUFFERED=1 APP_VERSION=v6]
```

Kiến trúc `linux/arm64`, chạy bằng user `app`, `APP_VERSION=v6` đúng như Dockerfile.

#### 6. Tag immutable

Giả sử có người sửa gấp một lỗi rồi build lại và push đè lên tag `v6` đang chạy production:

```text
$ docker build --platform linux/arm64 --build-arg APP_VERSION=v6-hotfix -t $REGISTRY/todo-api:v6 . --quiet
sha256:8cdc9478b3887bd07dfd18c8d2ddcaf89fdd4b140214a8e57ad74f2e53516e87
$ docker push $REGISTRY/todo-api:v6 2>&1 | tail -1
error from registry: The image tag 'v6' already exists in the 'todo-api' repository and cannot be overwritten because the tag is immutable.
```

ECR từ chối vì repository đặt `IMMUTABLE`. Nếu tag có thể bị ghi đè, `v6` hôm nay và `v6` ngày mai là hai image khác nhau: task ECS khởi động lại sẽ chạy code khác mà không ai deploy, và rollback về `v6` không còn chắc chắn. Với immutable, bản sửa phải có tag mới (`v6.1`), và lịch sử deploy luôn rõ ràng.

Một chi tiết: push lại **đúng image đã có** (cùng digest) vào tag cũ vẫn thành công, vì không có gì bị thay đổi:

```text
$ docker push $REGISTRY/todo-api:v6.8 | tail -1     # đúng image đã có, cùng digest
v6.8: digest: sha256:7e9eadb92c5cc5461eafe60a41864c3fa688fe77a0541fd58ea4576d56287c18 size: 856
```

Nên trong pipeline CI, việc chạy lại một bước push không bị lỗi oan, còn push nội dung khác thì bị chặn. Cách chắc chắn nhất để chạy đúng một image, kể cả với repository mutable, là tham chiếu bằng digest: `todo-api@sha256:904f…` thay vì `todo-api:v6`.

#### 7. Quét lỗ hổng

##### 7.1. Basic scanning

Cấu hình quét ở mức registry đặt `SCAN_ON_PUSH` cho mọi repository khớp `todo-*`, nên image vừa push đã được quét. Kết quả nằm ở manifest `linux/arm64`, không ở image index:

```text
$ aws ecr describe-image-scan-findings --repository-name todo-api --image-id imageTag=v6

aws: [ERROR]: An error occurred (ScanNotFoundException) when calling the DescribeImageScanFindings operation: Image scan does not exist for the image with '{imageDigest:'null', imageTag:'v6'}' in the repository with name 'todo-api' in the registry with id '111122223333'

$ aws ecr describe-image-scan-findings --repository-name todo-api --image-id imageDigest=sha256:0edab35c... \
    --query "{status:imageScanStatus.status, counts:imageScanFindings.findingSeverityCounts}"
{
    "status": "COMPLETE",
    "counts": {
        "HIGH": 16,
        "MEDIUM": 11,
        "LOW": 3
    }
}

$ aws ecr describe-image-scan-findings ... --output json | jq -r '.imageScanFindings.findings[] | select(.severity=="HIGH") | [.name, (.attributes[] | select(.key=="package_name").value), (.attributes[] | select(.key=="package_version").value)] | @tsv' | sort -u | head -8
CVE-2026-107493	openssl	3.5.9-1~deb13u1
CVE-2026-107494	openssl	3.5.9-1~deb13u1
CVE-2026-107496	openssl	3.5.9-1~deb13u1
CVE-2026-121482	openssl	3.5.9-1~deb13u1
CVE-2026-124709	openssl	3.5.9-1~deb13u1
CVE-2026-136270	glibc	2.41-12+deb13u5
CVE-2026-148636	perl	5.40.1-6+deb13u1
CVE-2026-76642	util-linux	2.41.5-0+deb13u1
```

Gọi bằng tag `v6` báo `ScanNotFoundException` vì tag trỏ tới index. Image có 30 lỗ hổng đã biết, 16 ở mức HIGH, toàn bộ nằm trong gói của hệ điều hành Debian bên trong `python:3.14-slim` (openssl, glibc, util-linux...), không phải trong code hay boto3. Basic scanning miễn phí, dùng công nghệ của AWS, chỉ quét gói hệ điều hành, và mỗi image chỉ được quét tối đa một lần mỗi 24 giờ (tính cả lần quét lúc push). Kết quả là ảnh chụp tại lúc quét: một CVE mới công bố ngày mai sẽ không hiện ra nếu không quét lại.

##### 7.2. Enhanced scanning với Amazon Inspector

Đổi `scan_type = "ENHANCED"` trong `infra/ecr/terraform.tfvars` và apply (`0 added, 1 changed`). ECR giao việc quét cho Amazon Inspector và bật Inspector cho riêng ECR trong account; account chưa dùng bao giờ được 15 ngày miễn phí. Enhanced scanning thêm ba thứ: quét cả thư viện của ngôn ngữ (pip, npm, Maven, Go...), **quét liên tục** (khi có CVE mới, Inspector tự đánh giá lại image đã push trong khoảng thời gian cấu hình, mặc định ở đây là 7 ngày), và thông tin để xử lý: đã có bản vá chưa, có mã khai thác công khai chưa, điểm Inspector đã điều chỉnh theo môi trường.

Inspector chỉ quét image push sau khi bật, nên tôi push thêm `v6.7` (cùng code):

```text
$ aws inspector2 list-coverage --output text \
    --query "coveredResources[].[resourceType, resourceMetadata.ecrImage.tags[0]||'-', scanStatus.statusCode, scanStatus.reason]"
AWS_ECR_REPOSITORY	-	ACTIVE	SUCCESSFUL
AWS_ECR_CONTAINER_IMAGE	v6.7	INACTIVE	UNSUPPORTED_MEDIA_TYPE
AWS_ECR_CONTAINER_IMAGE	-	INACTIVE	UNSUPPORTED_MEDIA_TYPE
AWS_ECR_CONTAINER_IMAGE	-	ACTIVE	SUCCESSFUL

$ aws inspector2 list-findings --filter-criteria '{"ecrImageRepositoryName":[{"comparison":"EQUALS","value":"todo-api"}]}' \
    --query "findings[].severity" --output text | tr "\t" "\n" | sort | uniq -c
   9 HIGH
   1 LOW
   6 MEDIUM
```

Inspector cũng không quét index và attestation (`UNSUPPORTED_MEDIA_TYPE`), chỉ quét manifest ARM64 (`ACTIVE SUCCESSFUL`). Kết quả của enhanced scanning đọc được qua cùng API của ECR, với các trường mới:

```text
# Digest của manifest arm64 bên trong image index (ECR và Inspector quét manifest này, không quét index)
$ aws ecr describe-image-scan-findings --repository-name todo-api --image-id imageDigest=sha256:bb4d4e711b2e... \
    --query "imageScanFindings.findingSeverityCounts"   # v6.7
{
    "HIGH": 16,
    "MEDIUM": 11,
    "LOW": 3
}
$ ... | jq -r '.imageScanFindings.enhancedFindings[] | select(.severity=="HIGH") | [CVE, điểm, gói, bản vá, có mã khai thác] | @tsv'
CVE-2026-95691	8.1	openssl 3.5.9	0:3.5.10-1~deb13u1	NO
CVE-2026-78408	7.9	util-linux 2.41.5	NotAvailable	YES
CVE-2026-76642	7.8	util-linux 2.41.5	NotAvailable	YES
CVE-2026-78410	7.8	util-linux 2.41.5	NotAvailable	NO
CVE-2026-136270	7.8	glibc 2.41	0:2.41-12+deb13u6	YES
CVE-2026-107493	7.7	openssl 3.5.9	0:3.5.10-1~deb13u1	NO
CVE-2026-148636	7.5	perl 5.40.1	NotAvailable	NO
CVE-2026-95692	7.5	openssl 3.5.9	0:3.5.10-1~deb13u1	NO
CVE-2026-88823	7.5	openssl 3.5.9	0:3.5.10-1~deb13u1	NO
CVE-2026-84786	7.5	openssl 3.5.9	0:3.5.10-1~deb13u1	NO
CVE-2026-124709	7.5	openssl 3.5.9	0:3.5.10-1~deb13u1	NO
CVE-2026-121482	7.5	openssl 3.5.9	0:3.5.10-1~deb13u1	NO
CVE-2026-107496	7.5	openssl 3.5.9	0:3.5.10-1~deb13u1	NO
CVE-2026-107494	7.5	openssl 3.5.9	0:3.5.10-1~deb13u1	NO
CVE-2026-78409	7.0	util-linux 2.41.5	NotAvailable	NO
CVE-2026-84243	7.0	glibc 2.41	0:2.41-12+deb13u6	NO
```

Cột thứ tư là phiên bản đã vá, cột cuối cho biết đã có mã khai thác công khai chưa. Không có finding nào cho gói Python: boto3 và các thư viện đi kèm hiện không có lỗ hổng đã biết. Đọc như vậy dễ quyết định: 11 lỗ hổng HIGH của openssl và glibc **đã có bản vá** trong Debian, nên build lại với base image mới là hết; các lỗ hổng của util-linux và perl chưa có bản vá (`NotAvailable`), chỉ có thể chờ, hoặc đổi sang base image tối giản hơn không chứa các gói đó.

##### 7.3. Sửa: build lại với base image mới

Image `python:3.14-slim` trên Docker Hub được build lại thường xuyên với gói Debian mới nhất, nhưng Docker trên máy vẫn dùng bản đã tải từ trước. `--pull` bắt Docker kiểm tra và tải bản mới của base image:

```text
$ docker run --rm --entrypoint dpkg-query todo-api:v6 -W -f '${Package} ${Version}\n' openssl libc6
libc6 2.41-12+deb13u5
openssl 3.5.9-1~deb13u1
$ docker build --pull --platform linux/arm64 --build-arg APP_VERSION=v6.8 -t todo-api:v6.8 .
...
$ docker run --rm --entrypoint dpkg-query todo-api:v6.8 -W -f '${Package} ${Version}\n' openssl libc6
libc6 2.41-12+deb13u6
openssl 3.5.10-1~deb13u1
$ docker tag todo-api:v6.8 $REGISTRY/todo-api:v6.8 && docker push $REGISTRY/todo-api:v6.8 | tail -1
v6.8: digest: sha256:7e9eadb92c5cc5461eafe60a41864c3fa688fe77a0541fd58ea4576d56287c18 size: 856
```

Openssl từ `3.5.9` lên `3.5.10`, glibc từ `deb13u5` lên `deb13u6`, đúng các bản vá Inspector chỉ ra. Kết quả quét của hai image:

```text
$ aws ecr describe-image-scan-findings --repository-name todo-api --image-id imageDigest=sha256:bb4d4e711b2e... \
    --query "imageScanFindings.findingSeverityCounts"   # v6.7
{
    "HIGH": 16,
    "MEDIUM": 11,
    "LOW": 3
}
$ aws ecr describe-image-scan-findings --repository-name todo-api --image-id imageDigest=sha256:4a41abb2f72a... \
    --query "imageScanFindings.findingSeverityCounts"   # v6.8
{
    "HIGH": 5,
    "MEDIUM": 3
}
$ aws ecr describe-image-scan-findings --repository-name todo-api --image-id imageDigest=sha256:4a41abb2... --output json \
  | jq -r '.imageScanFindings.enhancedFindings[] | [.severity, (.packageVulnerabilityDetails.vulnerablePackages[0] | .name, .fixedInVersion)] | @tsv' | sort | uniq -c
   1 HIGH	perl	NotAvailable
   4 HIGH	util-linux	NotAvailable
   1 MEDIUM	dpkg	NotAvailable
   1 MEDIUM	shadow	1:4.17.4-2+deb13u1
   1 MEDIUM	util-linux	NotAvailable
```

Từ 30 xuống 8 lỗ hổng. Bảy trong tám chưa có bản vá. Riêng `shadow` đã có bản vá nhưng base image chưa kịp cập nhật; nếu cần, thêm `RUN apt-get update && apt-get upgrade -y` vào Dockerfile, đổi lại image lớn hơn một chút và build chậm hơn. Đây là lý do pipeline build image nên luôn dùng `--pull` (hoặc ghim base image theo digest và cập nhật digest định kỳ bằng công cụ như Dependabot), và nên build lại image định kỳ kể cả khi code không đổi.

Inspector cũng gửi finding sang EventBridge và Security Hub (Bài 37), nên có thể tự động chặn deploy hoặc báo cho team khi có lỗ hổng mức CRITICAL. Giá sau thời gian dùng thử: tính theo mỗi image được quét lúc push và mỗi lần quét lại tự động.

#### 8. Lifecycle policy

Push thêm `v6.1` tới `v6.6` để repository có 7 image mang tag `v*`, rồi xem trước lifecycle policy sẽ xoá gì. **Lifecycle policy preview** chạy rule trên dữ liệu thật mà không xoá gì:

```text
$ aws ecr describe-images --repository-name todo-api --output text \
    --query "sort_by(imageDetails,&imagePushedAt)[].[join(\`,\`,imageTags||[\`-\`]), imagePushedAt, imageManifestMediaType]"
-	2026-12-14T13:46:07.581000+07:00	application/vnd.oci.image.manifest.v1+json
-	2026-12-14T13:46:07.581000+07:00	application/vnd.oci.image.manifest.v1+json
v6	2026-12-14T13:46:07.872000+07:00	application/vnd.oci.image.index.v1+json
-	2026-12-14T13:47:38.647000+07:00	application/vnd.oci.image.manifest.v1+json
-	2026-12-14T13:47:38.659000+07:00	application/vnd.oci.image.manifest.v1+json
-	2026-12-14T13:47:45.663000+07:00	application/vnd.oci.image.manifest.v1+json
-	2026-12-14T13:47:45.666000+07:00	application/vnd.oci.image.manifest.v1+json
v6.1	2026-12-14T13:47:45.952000+07:00	application/vnd.oci.image.index.v1+json
-	2026-12-14T13:47:49.490000+07:00	application/vnd.oci.image.manifest.v1+json
-	2026-12-14T13:47:49.519000+07:00	application/vnd.oci.image.manifest.v1+json
v6.2	2026-12-14T13:47:49.894000+07:00	application/vnd.oci.image.index.v1+json
-	2026-12-14T13:47:53.500000+07:00	application/vnd.oci.image.manifest.v1+json
-	2026-12-14T13:47:53.501000+07:00	application/vnd.oci.image.manifest.v1+json
v6.3	2026-12-14T13:47:53.784000+07:00	application/vnd.oci.image.index.v1+json
-	2026-12-14T13:47:57.350000+07:00	application/vnd.oci.image.manifest.v1+json
-	2026-12-14T13:47:57.370000+07:00	application/vnd.oci.image.manifest.v1+json
v6.4	2026-12-14T13:47:57.635000+07:00	application/vnd.oci.image.index.v1+json
-	2026-12-14T13:48:01.250000+07:00	application/vnd.oci.image.manifest.v1+json
-	2026-12-14T13:48:01.252000+07:00	application/vnd.oci.image.manifest.v1+json
v6.5	2026-12-14T13:48:01.511000+07:00	application/vnd.oci.image.index.v1+json
-	2026-12-14T13:48:05.064000+07:00	application/vnd.oci.image.manifest.v1+json
-	2026-12-14T13:48:05.084000+07:00	application/vnd.oci.image.manifest.v1+json
v6.6	2026-12-14T13:48:05.377000+07:00	application/vnd.oci.image.index.v1+json
$ aws ecr start-lifecycle-policy-preview --repository-name todo-api --query status --output text
IN_PROGRESS
$ aws ecr get-lifecycle-policy-preview --repository-name todo-api \
    --query "{status:status, expire:previewResults[].[join(\`,\`,imageTags||[\`-\`]), appliedRulePriority, imagePushedAt], summary:summary}" --output json
{
    "status": "COMPLETE",
    "expire": [
        [
            "v6",
            2,
            "2026-12-14T13:46:07.872000+07:00"
        ],
        [
            "v6.1",
            2,
            "2026-12-14T13:47:45.952000+07:00"
        ]
    ],
    "summary": {
        "expiringImageTotalCount": 2
    }
}
```

Rule 2 giữ 5 image `v*` mới nhất theo thời gian push, nên `v6` và `v6.1` sẽ bị xoá, kèm các manifest con của chúng. Hai manifest lẻ lúc 13:47:38 là phần còn lại của lần push `v6-hotfix` bị từ chối ở mục 6: layer và manifest đã lên trước khi ECR từ chối gắn tag. Chúng không thuộc index nào, nên rule 1 sẽ xoá sau 1 ngày. ECR chạy lifecycle policy định kỳ, image bị xoá trong vòng 24 giờ sau khi thoả điều kiện.

Ba lưu ý khi viết lifecycle policy:

- Đặt số lượng giữ lại lớn hơn số phiên bản có thể cần rollback, và đừng để rule chạm tới image đang chạy. `imageCountMoreThan` chỉ đếm theo thời gian push, không biết image nào đang được ECS dùng. `sinceImagePulled` an toàn hơn cho trường hợp này: image còn được kéo thì không bị xoá.
- Mỗi image chỉ bị một rule xét (rule có priority nhỏ nhất khớp với nó).
- Luôn chạy preview trước khi gắn policy mới vào repository có image production.

#### 9. Chia sẻ image: account khác, region khác, registry bên ngoài

##### 9.1. Repository policy cho account khác

IAM policy trong account A không cho người ở account B kéo image. Muốn account B (ví dụ account production, Bài 50) kéo image từ repository ở account A (account build), gắn **repository policy** (resource-based policy, như bucket policy của S3) vào repository:

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Sid": "ProdAccountPull",
    "Effect": "Allow",
    "Principal": { "AWS": "arn:aws:iam::444455556666:root" },
    "Action": [
      "ecr:BatchGetImage",
      "ecr:GetDownloadUrlForLayer",
      "ecr:BatchCheckLayerAvailability"
    ]
  }]
}
```

Account B vẫn phải cấp quyền IAM (gồm `ecr:GetAuthorizationToken`) cho role của nó. Cả hai phía cùng cho phép thì mới kéo được, giống truy cập S3 khác account. Với AWS Organizations, có thể dùng điều kiện `aws:PrincipalOrgID` thay vì liệt kê từng account.

##### 9.2. Replication

**Replication** ở mức registry tự sao chép image sang region khác (cross-region) hoặc account khác (cross-account) mỗi khi push. Dùng khi chạy ECS ở nhiều region (kéo image ở region gần, không phụ thuộc region gốc) hoặc khi có kế hoạch khôi phục thảm hoạ (Bài 51). Chỉ image push sau khi bật replication mới được sao chép; có thể lọc theo tiền tố tên repository. Tính tiền lưu trữ ở mỗi nơi và phí truyền dữ liệu giữa các region.

##### 9.3. Pull through cache

**Pull through cache** cho ECR làm bộ đệm của registry khác: Docker Hub, ECR Public, GitHub Container Registry, Quay, Kubernetes registry, Azure, GitLab, và ECR của account hay region khác. Lần đầu kéo, ECR tải image từ registry gốc và lưu lại; các lần sau kéo từ ECR. Lợi ích: không bị giới hạn pull của Docker Hub, kéo được qua VPC endpoint mà không cần Internet, và image tự được quét như image của bạn. Thử với ECR Public, loại không cần credentials:

```text
$ aws ecr create-pull-through-cache-rule --ecr-repository-prefix ecr-public --upstream-registry-url public.ecr.aws
{
    "ecrRepositoryPrefix": "ecr-public",
    "upstreamRegistryUrl": "public.ecr.aws",
    "createdAt": "2026-12-14T13:55:32.723000+07:00",
    "registryId": "111122223333"
}
$ docker pull --platform linux/arm64 $REGISTRY/ecr-public/docker/library/python:3.14-slim | tail -2
Status: Downloaded newer image for 111122223333.dkr.ecr.ap-southeast-1.amazonaws.com/ecr-public/docker/library/python:3.14-slim
111122223333.dkr.ecr.ap-southeast-1.amazonaws.com/ecr-public/docker/library/python:3.14-slim
$ aws ecr describe-repositories --query "repositories[].[repositoryName, imageTagMutability, createdAt]" --output text
todo-api	IMMUTABLE	2026-12-14T13:45:57.165000+07:00
ecr-public/docker/library/python	MUTABLE	2026-12-14T13:55:33.415000+07:00
```

Repository `ecr-public/docker/library/python` được ECR tự tạo ở lần kéo đầu. Dockerfile có thể đổi dòng `FROM` thành địa chỉ này để build trong VPC không có Internet. Với Docker Hub và các registry cần đăng nhập, credentials của registry gốc được lưu trong Secrets Manager (Bài 34) với tên bắt đầu bằng `ecr-pullthroughcache/`. Dọn thử nghiệm:

```text
$ aws ecr delete-pull-through-cache-rule --ecr-repository-prefix ecr-public --query ecrRepositoryPrefix --output text
ecr-public
$ aws ecr delete-repository --repository-name ecr-public/docker/library/python --force --query repository.repositoryName --output text
ecr-public/docker/library/python
```

##### 9.4. Kéo image trong VPC không có Internet

Task ECS trong private subnet kéo image từ ECR theo hai đường: qua NAT Gateway ra Internet (tính phí xử lý dữ liệu của NAT cho mỗi GB, Bài 10), hoặc qua VPC endpoint. Cần ba endpoint: `com.amazonaws.<region>.ecr.api` (gọi API, lấy token), `com.amazonaws.<region>.ecr.dkr` (giao thức Docker registry), và **gateway endpoint cho S3**, vì layer của image thực chất được tải từ S3. Thiếu gateway endpoint S3 là lỗi hay gặp: task lấy được token, đọc được manifest, rồi treo ở bước tải layer. Bài 40 dựng các endpoint này cho ECS.

#### 10. Kiểm tra

**Mức 1: chạy script.** `check-38.sh` kiểm tra repository, lifecycle policy, kiến trúc của image, kéo image về chạy thử, thử push đè tag và trạng thái quét sau khi dọn:

```text
$ bash check-38.sh
PASS  1. repository todo-api: tag immutable, mã hoá AES256
PASS  2. lifecycle policy có 2 rule
PASS  3. image v6.8 có manifest linux/arm64
PASS  4. kéo v6.8 từ ECR, chạy được, /api/info trả version v6.8
PASS  5. push image khác vào tag v6.8 bị từ chối (immutable)
PASS  6. registry về BASIC scanning, không còn pull through cache rule
Kết quả: 6 PASS, 0 FAIL
```

**Mức 2: tự kiểm bằng tay.**

- Mở image `v6.8` trên console, xem tab **Vulnerabilities** của manifest ARM64 và so với kết quả CLI.
- Tìm event `PutImage` trong CloudTrail event history (Bài 37) và xem ai, từ IP nào đã push.
- Sửa `app.py` một dòng, build `v6.9`, push, và xem trong log push những layer nào được gửi lên, những layer nào báo `Layer already exists`.

**Mức 3: tự làm thêm.**

- Build image cho hai kiến trúc một lần: `docker buildx build --platform linux/amd64,linux/arm64 --push -t $REGISTRY/todo-api:v6.9 .`, rồi xem index có mấy manifest.
- Thử build bằng base image `python:3.14-alpine` hoặc distroless, so sánh kích thước và số lỗ hổng.
- Bật replication sang `ap-northeast-1` cho repository `todo-*`, push một tag mới và kiểm tra image có ở region đích.

#### 11. Dọn tài nguyên

Enhanced scanning dừng lại sau khi xem kết quả, để không bị tính tiền khi hết thời gian dùng thử: đặt `scan_type = "BASIC"`, apply (`0 added, 1 changed`), rồi tắt Inspector cho ECR:

```text
$ aws inspector2 disable --resource-types ECR --query "accounts[0].{status:status, ecr:resourceStatus.ecr}"
{
    "status": "DISABLING",
    "ecr": "DISABLING"
}
```

Lưu ý tài liệu ECR: chuyển giữa enhanced và basic làm mất kết quả quét cũ. Repository `todo-api` và image `v6.8` **giữ lại** cho Bài 39. Chi phí lưu trữ vài image khoảng 70 MB mỗi image, đã dùng chung layer, chỉ vài cent mỗi tháng. Dừng series ở đây thì xoá stack:

```bash
terraform -chdir=infra/ecr destroy   # force_delete = true: xoá cả image bên trong
docker logout $REGISTRY
```

#### Tóm tắt

- ECR là registry riêng của AWS: quyền bằng IAM, gần nơi chạy, không bị giới hạn pull, tích hợp quét lỗ hổng, lifecycle policy, replication. Mỗi account có một private registry ở mỗi region.
- `aws ecr get-login-password | docker login` đổi credentials IAM thành token 12 giờ cho Docker. ECS kéo image bằng task execution role, không cần đăng nhập.
- Image build cho đúng kiến trúc nơi chạy (`--platform linux/arm64` cho Graviton). BuildKit đẩy lên một image index trỏ tới manifest của từng kiến trúc và attestation.
- Tag immutable chặn ghi đè tag bằng nội dung khác; tham chiếu bằng digest là cách chắc chắn nhất để chạy đúng một image.
- Basic scanning miễn phí, quét gói hệ điều hành lúc push. Enhanced scanning (Inspector) quét cả thư viện của ngôn ngữ, quét lại liên tục, cho biết có bản vá hay mã khai thác chưa. Build lại với `--pull` để nhận bản vá của base image.
- Lifecycle policy xoá (hoặc archive) image cũ theo số lượng hay theo thời gian; luôn xem preview trước.
- Chia sẻ image cho account khác bằng repository policy; sang region hay account khác tự động bằng replication; làm bộ đệm cho Docker Hub hay ECR Public bằng pull through cache; kéo image trong VPC không có Internet cần endpoint `ecr.api`, `ecr.dkr` và gateway endpoint S3.

#### Góc ôn thi SAA

| Đề nói | Nghĩ ngay tới |
|---|---|
| Lưu Docker image riêng cho ECS, EKS, Lambda | Amazon ECR (private) |
| Phát hành image công khai cho mọi người | ECR Public |
| Account khác cần kéo image | Repository policy cho account đó + IAM ở account kia |
| Image cần có sẵn ở nhiều region | ECR replication (cross-region) |
| Bị giới hạn pull của Docker Hub, cần image Docker Hub trong VPC private | ECR pull through cache |
| Task trong private subnet kéo image không qua NAT | Interface endpoint `ecr.api`, `ecr.dkr` + gateway endpoint S3 |
| Không cho phép ghi đè tag đã deploy | Tag immutability |
| Giảm chi phí lưu image cũ, tự xoá image không tag | ECR lifecycle policy |
| Quét lỗ hổng image khi push, miễn phí | ECR basic scanning |
| Quét liên tục, cả thư viện của ngôn ngữ | ECR enhanced scanning (Amazon Inspector) |
| Mã hoá image bằng khoá của mình | Repository dùng KMS (chọn lúc tạo) |

#### Câu hỏi ôn tập

**1.** Task ECS báo `CannotPullContainerError` khi chạy trong private subnet không có NAT Gateway. Đã có interface endpoint `ecr.api` và `ecr.dkr`. Còn thiếu gì?

<details markdown="1">
<summary>Đáp án</summary>

Gateway endpoint cho S3 (gắn vào route table của private subnet). Layer của image được tải từ S3; hai interface endpoint chỉ phục vụ API và manifest. Nếu task gửi log lên CloudWatch Logs thì cần thêm endpoint `logs`. Kiểm tra thêm security group của interface endpoint cho phép HTTPS từ task, và task execution role có quyền pull.

</details>

**2.** Team deploy tag `latest` cho mọi môi trường. Một ngày ECS thay một task bị lỗi bằng task mới và task mới chạy code chưa được duyệt. Vì sao, và nên sửa thế nào?

<details markdown="1">
<summary>Đáp án</summary>

Tag `latest` trên repository mutable đã bị push đè bằng image mới. Task mới kéo `latest` lúc khởi động nên nhận image khác. Sửa: đặt repository immutable, mỗi build một tag riêng (phiên bản hoặc commit SHA), task definition tham chiếu tag cụ thể hoặc digest. ECS cũng tự ghim digest của image khi deploy service, nhưng không nên dựa vào tag trôi.

</details>

**3.** Công ty build image ở account tooling và chạy ở account production, cùng region. Cách đơn giản nhất để production kéo được image?

<details markdown="1">
<summary>Đáp án</summary>

Gắn repository policy ở account tooling cho phép principal của account production (hoặc cả Organization qua `aws:PrincipalOrgID`) các action pull. Task execution role ở account production cần quyền IAM tương ứng. Nếu production ở region khác hoặc cần độc lập với account tooling, dùng cross-account replication.

</details>

**4.** Bộ phận bảo mật yêu cầu: mọi image phải được quét lỗ hổng cả gói hệ điều hành và thư viện Python, và được đánh giá lại khi có CVE mới. Cấu hình gì?

<details markdown="1">
<summary>Đáp án</summary>

Enhanced scanning ở mức registry với `CONTINUOUS_SCAN` (Amazon Inspector). Basic scanning không quét thư viện của ngôn ngữ và chỉ quét tại thời điểm push hoặc khi quét tay. Kết hợp EventBridge để báo hoặc chặn deploy khi có finding mức CRITICAL.

</details>

**5.** Repository có hàng nghìn image từ CI, chi phí lưu trữ tăng mỗi tháng. Làm sao giảm mà không mất khả năng rollback?

<details markdown="1">
<summary>Đáp án</summary>

Lifecycle policy: xoá image không tag sau vài ngày; với image có tag, giữ N bản gần nhất theo tiền tố (`release-*` giữ nhiều, `dev-*` giữ ít), hoặc dùng `sinceImagePulled` để chỉ xoá image lâu không ai kéo; image cũ cần giữ để kiểm toán thì chuyển sang lớp lưu trữ archive thay vì xoá. Chạy preview trước khi áp dụng.

</details>

Bài tiếp theo chạy image này trên Amazon ECS: tạo cluster, viết task definition và giải thích từng tham số, chạy task Fargate ARM64 đầu tiên.
