---
layout: post
title:  "381. AWS cho backend developer (Bài 52: Ghép lại: dựng toàn bộ todo app bằng một script Terraform và soát kiến trúc theo Well-Architected Framework)."
date:   2026-11-30 16:30:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, Architecture, Well-Architected, Terraform, ECS, CloudFront]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 52
---
Mỗi bài trước dựng một phần của todo app rồi xoá đi để tiết kiệm: mạng ở Bài 8–11, ECS ở Bài 39–40, CloudFront ở Bài 26–27, Cognito ở Bài 36, backup ở Bài 51. Bài này ghép tất cả lại thành một hệ thống chạy thật: trình duyệt mở `https://todo.example.com`, đăng nhập bằng Cognito, gọi API chạy trên ECS Fargate, dữ liệu nằm trong DynamoDB, mọi thứ sau CloudFront và WAF.

Bài có hai phần. Phần đầu dựng cả hệ thống bằng **một script** gọi lần lượt chín stack Terraform, đo mỗi bước mất bao lâu; tổng thời gian đó chính là một phần RTO của chiến lược backup and restore ở Bài 51. Phần sau soát kiến trúc theo **AWS Well-Architected Framework**, khung đánh giá mà bốn domain của đề SAA-C03 dựa vào, và dùng Well-Architected Tool để tìm rủi ro còn lại.

> **Trong bài này**
> - **Bạn sẽ làm được:** vẽ và giải thích đường đi của một request qua toàn bộ kiến trúc; viết script dựng lại hạ tầng theo thứ tự phụ thuộc, có cổng an toàn đọc plan trước khi apply; chạy lại script an toàn nhiều lần; đánh giá kiến trúc theo sáu trụ cột Well-Architected; dùng Well-Architected Tool để ghi nhận rủi ro.
> - **Thời gian:** khoảng 90 phút, trong đó script chạy khoảng 11 phút.
> - **Chi phí:** khoảng 0,16 USD mỗi giờ khi chạy (4 interface endpoint ở 2 AZ 0,104 USD, ALB khoảng 0,03 USD, 2 task Fargate ARM 0,025 USD), cộng WAF 5 USD mỗi tháng và 1 USD mỗi rule, chia theo giờ. Lab vài giờ khoảng 0,5 USD. Well-Architected Tool miễn phí. **Xoá ngay sau lab.**
> - **Cần có:** các stack Terraform của những bài trước trong `infra/`; Docker để build image (tôi dùng OrbStack trên Mac ARM); hosted zone trên Route 53 (Bài 20).
> - **Đề thi SAA-C03:** đề không hỏi thuộc lòng Well-Architected Framework, nhưng bốn domain bảo mật, độ tin cậy, hiệu năng, chi phí chính là bốn trụ cột của nó, và nhiều câu hỏi là các nguyên tắc thiết kế của framework viết thành tình huống.

> **Thuật ngữ trong bài**
> - **Stack**: một thư mục Terraform với state riêng, ví dụ `infra/ecs`. Chia hạ tầng thành nhiều stack giúp mỗi lần apply nhỏ, ít rủi ro, nhưng phải dựng theo đúng thứ tự phụ thuộc.
> - **Idempotent**: chạy lại bao nhiêu lần cũng cho cùng kết quả; lần chạy sau không tạo thêm hay phá hỏng gì.
> - **Pillar** (trụ cột): một trong sáu nhóm câu hỏi của Well-Architected Framework.
> - **HRI** (high risk issue): câu trả lời trong Well-Architected Tool cho thấy kiến trúc thiếu một thực hành quan trọng.

#### 1. Kiến trúc cuối cùng

Sau 51 bài, todo app có các thành phần sau, mỗi thành phần là một stack Terraform riêng:

```text
                        Người dùng (trình duyệt)
                                  │ HTTPS todo.example.com
                                  ▼
 ┌──────────────── us-east-1 (global) ────────────────┐
 │ Route 53 (alias) ──► CloudFront ◄── WAF web ACL     │   stack web, waf
 │                      │        │    (rate limit,     │
 │       /* (cache) ────┘        └──── /api/* (không   │
 │       S3 bucket frontend            cache, header   │
 │       (OAC, private)                bí mật)         │
 └────────────────────────────────────────┬────────────┘
                                          │ HTTPS ecs.example.com
 ┌──────────────── ap-southeast-1 ────────▼─────────────────────────────┐
 │ VPC 10.0.0.0/16, hai AZ                                               │
 │  public subnet:  ALB (chỉ nhận IP của CloudFront)                     │ stack network,
 │  private subnet: task Fargate ARM64 (2–4 task, auto scaling theo CPU) │ ecs
 │                    │ gateway endpoint      │ interface endpoint       │
 │                    ▼                       ▼                          │
 │                 DynamoDB todos         ECR, CloudWatch Logs, SSM      │ stack dynamodb,
 │                 (PITR)                 Parameter Store /todo/prod     │ ecr, config
 │  Cognito user pool (managed login, JWT) ──► app kiểm chữ ký JWT       │ stack auth
 │  AWS Backup: plan hằng đêm, copy sang Tokyo                           │ stack backup
 │  CloudTrail (trail todo-trail), CloudWatch alarm, budget              │
 └───────────────────────────────────────────────────────────────────────┘
```

Đường đi của một request `GET /api/todos`:

1. Trình duyệt hỏi DNS `todo.example.com`; Route 53 trả bản ghi alias tới CloudFront (Bài 20, 26).
2. CloudFront ở edge gần người dùng; WAF kiểm tra request (rate limit, managed rule) trước (Bài 37).
3. Path `/api/*` khớp behavior không cache; CloudFront gọi `ecs.example.com` qua HTTPS, gắn header bí mật `X-Origin-Verify` (Bài 27).
4. Security group của ALB chỉ nhận IP của CloudFront; listener rule chỉ forward request có đúng header, còn lại trả 403 (Bài 27, 40).
5. ALB chọn một task healthy trong target group kiểu `ip` (Bài 40).
6. Task kiểm tra JWT của Cognito bằng JWKS lấy từ Parameter Store (Bài 34, 36), rồi query DynamoDB qua gateway endpoint, không ra Internet (Bài 9, 32).

Những thứ không nằm trên đường đi của request nhưng giữ hệ thống chạy: Auto Scaling của ECS service, CloudWatch Logs và alarm (Bài 47), CloudTrail (Bài 37), AWS Backup (Bài 51), pipeline GitHub Actions + OIDC deploy image mới (Bài 49).

#### 2. Well-Architected Framework

**AWS Well-Architected Framework** là bộ nguyên tắc và câu hỏi AWS dùng để đánh giá một kiến trúc, chia làm sáu trụ cột (pillar). Đề SAA-C03 không hỏi thuộc lòng framework, nhưng bốn domain của đề gần như trùng bốn trụ cột (bảo mật, độ tin cậy, hiệu năng, chi phí), và nhiều câu hỏi chính là "nguyên tắc thiết kế" của framework viết thành tình huống.

| Trụ cột | Câu hỏi chính | Todo app đã làm gì | Còn thiếu gì |
|---|---|---|---|
| **Operational excellence** (vận hành) | Có thay đổi hệ thống an toàn, thường xuyên, quan sát được không? | Mọi thứ là Terraform (Bài 48); deploy qua pipeline (Bài 49); log, metric, alarm (Bài 47); rolling deploy với circuit breaker (Bài 40) | Runbook khi alarm kêu; game day thử sự cố định kỳ |
| **Security** (bảo mật) | Ai được làm gì, dữ liệu được bảo vệ ra sao, phát hiện sự cố thế nào? | Không có access key dài hạn (Identity Center, role, OIDC); task trong private subnet; ALB chỉ nhận CloudFront; WAF; mã hoá at rest và in transit; CloudTrail | GuardDuty, Security Hub bật thường trực (Bài 37 chỉ bật để thử); nhiều tài khoản với SCP (Bài 50) |
| **Reliability** (độ tin cậy) | Hệ thống có tự phục hồi khi một phần hỏng không, và khôi phục sau thảm hoạ ra sao? | Hai AZ; ECS thay task hỏng; DynamoDB tự chép ba AZ; PITR và AWS Backup copy sang Tokyo (Bài 51) | Chưa thử khôi phục cả hệ thống ở Tokyo; ECR chưa replicate sang Tokyo |
| **Performance efficiency** (hiệu năng) | Có dùng đúng loại tài nguyên và theo dõi hiệu năng không? | CloudFront cache frontend; DynamoDB on-demand; Fargate ARM64 (Graviton); auto scaling theo CPU | Đo tải thật để chọn cỡ task; DAX nếu đọc nhiều (Bài 33) |
| **Cost optimization** (chi phí) | Có trả tiền cho thứ không dùng không? | Serverless và on-demand; không có NAT Gateway (dùng endpoint); budget cảnh báo (Bài 2); tag `Project` | Bật cost allocation tag; Savings Plans khi tải ổn định; interface endpoint tính tiền theo giờ, so lại với NAT khi có nhiều dịch vụ |
| **Sustainability** (bền vững) | Có giảm tài nguyên lãng phí và tác động môi trường không? | Graviton (ít điện hơn cho cùng việc); scale về tối thiểu khi ít tải; lifecycle xoá dữ liệu cũ | Scale về 0 ngoài giờ cho môi trường dev |

Trụ cột thứ sáu, sustainability, được thêm năm 2021. Framework còn có các **lens** cho từng loại workload (serverless, SaaS, machine learning, generative AI...), mỗi lens thêm câu hỏi riêng.

**AWS Well-Architected Tool** trên console cho phép khai báo một workload, trả lời các câu hỏi của từng trụ cột, rồi nhận danh sách rủi ro (high risk, medium risk) và gợi ý cải thiện. Công cụ miễn phí; mục 6 dùng nó cho todo app.

#### 3. Dựng toàn bộ bằng một script

##### 3.1. Thứ tự phụ thuộc

Chín stack phải dựng theo thứ tự, vì stack sau đọc tài nguyên của stack trước (qua data source theo tên, hoặc output):

| Thứ tự | Stack | Tạo gì | Cần có trước |
|---|---|---|---|
| 1 | `network` | VPC, subnet, route table, gateway endpoint S3 và DynamoDB, interface endpoint ECR, Logs, SSM | Không |
| 2 | `dynamodb` | Bảng `todos` (PITR, tag `Backup=daily`) | Không |
| 3 | `config` | Parameter Store `/todo/prod/*` | Không |
| 4 | `auth` | Cognito user pool, app client, managed login; ghi JWKS vào Parameter Store | `config` (cùng nhánh tham số) |
| 5 | `ecr` | Repo `todo-api` (tag bất biến) | Không |
| 6 | image | Build image ARM64 từ mã nguồn, đẩy lên ECR | `ecr` |
| 7 | `ecs` | ALB, chứng chỉ `ecs.<domain>`, cluster, task definition, service, auto scaling | `network`, `ecr` + image, `config`, `dynamodb` |
| 8 | `waf` | Web ACL cho CloudFront (ở `us-east-1`) | Không |
| 9 | `web` | Bucket frontend, CloudFront, chứng chỉ `todo.<domain>`, bản ghi DNS, listener rule chặn request không đi qua CloudFront | `ecs` (ALB), `waf` |
| 10 | `backup` | Vault, backup plan, copy sang Tokyo (Bài 51) | `dynamodb` |

Hai thay đổi nhỏ so với các bài trước để ghép được ECS với CloudFront. Stack `web` ở Bài 27 trỏ cứng vào ALB của Auto Scaling group; giờ nó nhận tên ALB, target group và tên miền origin qua biến (`api_alb_name`, `api_tg_name`, `api_host`). Stack `ecs` có thêm biến `alb_cloudfront_only`: khi `true`, security group của ALB chỉ nhận HTTPS từ managed prefix list `com.amazonaws.global.cloudfront.origin-facing`, giống lớp bảo vệ thứ nhất của Bài 27.

```hcl
# infra/web/terraform.tfvars (thêm cho Bài 52)
api_alb_name      = "todo-ecs-alb"
api_tg_name       = "todo-ecs-api"
api_host          = "ecs.example.com" # stack infra/ecs đã tạo bản ghi và chứng chỉ cho tên này
create_api_record = false

# infra/ecs/terraform.tfvars
alb_cloudfront_only = true
```

##### 3.2. Script có cổng an toàn

`tools/up.sh` gọi lần lượt từng stack. Điều quan trọng nhất của một script dựng lại hạ tầng là **không bao giờ apply mù**: Bài 29 đã có lần một `apply` không đọc plan làm database replica bị tạo lại. Hàm `stack` lưu plan ra file, kiểm tra plan không có tài nguyên nào bị xoá hay thay thế, rồi mới apply đúng file plan đó:

```bash
stack() {  # stack <thư mục> [tham số -var...]
  local s=$1; shift; local t=$(date +%s)
  terraform -chdir=$I/$s init -input=false -no-color >/dev/null
  terraform -chdir=$I/$s plan -input=false -no-color -out=up.tfplan "$@" > $I/$s/up-plan.log 2>&1 || { log "$s: plan lỗi"; tail -20 $I/$s/up-plan.log; exit 1; }
  local sum=$(grep -E '^Plan:|^No changes' $I/$s/up-plan.log)
  # Cổng an toàn: dựng lại từ đầu thì không được có tài nguyên nào bị xoá hay thay thế
  if grep -qE 'must be replaced|will be destroyed' $I/$s/up-plan.log; then
    log "$s: DỪNG, plan có xoá hoặc thay thế: $sum"; exit 1
  fi
  terraform -chdir=$I/$s apply -input=false -no-color up.tfplan > $I/$s/up-apply.log 2>&1 || { log "$s: apply lỗi"; tail -20 $I/$s/up-apply.log; exit 1; }
  log "$(printf '%-9s %-55s %4ss' $s "$sum" $(( $(date +%s) - t )))"
}

image() {  # build image ARM64 từ mã nguồn, đẩy lên ECR
  local t=$(date +%s) tag=$1
  local repo=$(terraform -chdir=$I/ecr output -raw repository_url)
  aws ecr get-login-password | docker login --username AWS --password-stdin ${repo%%/*} >/dev/null 2>&1
  docker build --platform linux/arm64 --build-arg APP_VERSION=$tag -t $repo:$tag $D/gh-repo/api >/dev/null 2>&1
  docker push $repo:$tag >/dev/null 2>&1
  log "$(printf '%-9s %-55s %4ss' image "đẩy todo-api:$tag lên ECR" $(( $(date +%s) - t )))"
}

TAG=$(git -C $D/gh-repo rev-parse --short HEAD)
log "Bắt đầu dựng todo app, image tag $TAG"
stack network                      # VPC, subnet, gateway endpoint; bật interface endpoint cho ECS
stack dynamodb                     # bảng todos
stack config                       # Parameter Store /todo/prod/*
stack auth                         # Cognito user pool, app client, managed login
stack ecr                          # repo todo-api
image $TAG
stack ecs -var image_tag=$TAG      # ALB, cluster, service Fargate, auto scaling
stack waf                          # web ACL cho CloudFront (us-east-1)
WAF=$(terraform -chdir=$I/waf output -raw web_acl_arn)
stack web -var web_acl_arn=$WAF    # S3 + CloudFront + chứng chỉ + bản ghi DNS
stack backup                       # AWS Backup: plan hằng đêm, copy sang Tokyo
log "Xong sau $(( $(date +%s) - T0 )) giây"
```

Vài điểm trong script:

- `terraform apply up.tfplan` apply **đúng** plan vừa kiểm tra. Nếu chạy `apply` không kèm file, Terraform lập plan mới, có thể khác plan đã đọc nếu hạ tầng vừa thay đổi.
- Cổng an toàn chặn mọi plan có `will be destroyed` hoặc `must be replaced`. Dựng lại từ đầu thì chỉ có tạo mới; nếu plan muốn xoá gì đó, có điều bất thường và người phải xem.
- Image được build cho `linux/arm64` vì task chạy Graviton (Bài 38, 40), tag bằng commit ngắn của mã nguồn, giống pipeline Bài 49.
- `set -euo pipefail`: bước nào lỗi thì dừng ngay, không chạy tiếp các bước phụ thuộc.

##### 3.3. Chạy lần đầu

```text
$ bash tools/up.sh
[14:13:32] Bắt đầu dựng todo app, image tag 112791a
[14:14:35] network   Plan: 6 to add, 0 to change, 0 to destroy.                63s
[14:14:40] dynamodb  No changes. Your infrastructure matches the configuration.    5s
[14:14:46] config    Plan: 3 to add, 0 to change, 0 to destroy.                 6s
[14:14:56] auth      Plan: 9 to add, 0 to change, 0 to destroy.                10s
[14:15:01] ecr       Plan: 3 to add, 0 to change, 0 to destroy.                 5s
[14:15:08] image     đẩy todo-api:112791a lên ECR                           7s
[14:19:49] ecs       Plan: 27 to add, 0 to change, 0 to destroy.              281s
[14:20:02] waf       Plan: 3 to add, 0 to change, 0 to destroy.                13s
[14:24:44] web       Plan: 22 to add, 0 to change, 0 to destroy.              281s
[14:24:52] backup    No changes. Your infrastructure matches the configuration.    8s
[14:24:52] Xong sau 680 giây
```

Script tạo 73 tài nguyên mới trong **11 phút 20 giây**; cộng phần nền của `network`, bảng `todos` và stack `backup` có sẵn, cả hệ thống có 97 tài nguyên. Hai bước chiếm gần hết thời gian, mỗi bước khoảng 4 phút 40 giây:

- `ecs`: chờ chứng chỉ ACM được xác thực qua DNS, ALB chuyển sang active, và service có đủ 2 task healthy.
- `web`: chờ chứng chỉ ở `us-east-1` và distribution CloudFront deploy ra các edge location.

Con số này lạc quan hơn một lần khôi phục thật ở mấy điểm, cần nói rõ:

- VPC và subnet của `network` giữ lại suốt series; lần này script chỉ thêm 4 interface endpoint (6 tài nguyên, 63 giây). Dựng VPC từ đầu mất thêm khoảng một phút.
- Bảng `todos` và stack `backup` đã có sẵn từ Bài 51 (dòng `No changes`). Dựng mới, hai stack này mất thêm khoảng nửa phút.
- Image build gần như tức thì vì Docker còn cache các layer. Build sạch mất vài phút.
- Bảng mới là bảng rỗng. Khôi phục dữ liệu từ backup (Bài 51 đo được khoảng 3 phút cho bảng nhỏ) rồi trỏ app vào bảng khôi phục là việc riêng, chưa nằm trong script.
- Hosted zone, trail CloudTrail và tài khoản đã có sẵn. Ở Region khác, phải tạo lại endpoint, chứng chỉ ACM cho ALB và có image trong ECR của Region đó (ECR replication giải quyết việc này).

Dù vậy, con số cho thấy với IaC, phần "dựng lại hạ tầng" của RTO chỉ còn vài chục phút; phần còn lại là dữ liệu và con người (phát hiện sự cố, quyết định chuyển).

##### 3.4. Chạy lại: script có idempotent không?

Script dựng lại hạ tầng phải chạy lại được an toàn, ví dụ khi lần trước dừng giữa chừng. Lần chạy thứ hai, mọi stack đều `No changes`, nhưng script dừng ở bước image:

```text
$ bash tools/up.sh   # chạy lần hai, không đổi gì
[14:27:41] Bắt đầu dựng todo app, image tag 112791a
[14:27:49] network   No changes. Your infrastructure matches the configuration.    8s
[14:27:55] dynamodb  No changes. Your infrastructure matches the configuration.    6s
[14:28:00] config    No changes. Your infrastructure matches the configuration.    5s
[14:28:08] auth      No changes. Your infrastructure matches the configuration.    8s
[14:28:13] ecr       No changes. Your infrastructure matches the configuration.    5s
```

Không có thông báo lỗi vì output của `docker push` bị bỏ đi; đẩy tay thì thấy lý do:

```text
$ docker push 111122223333.dkr.ecr.ap-southeast-1.amazonaws.com/todo-api:112791a
aed25a972f13: Layer already exists
error from registry: The image tag '112791a' already exists in the 'todo-api' repository and cannot be overwritten because the tag is immutable.
```

Repo ECR đặt tag **bất biến** (Bài 38): một tag đã có thì không ghi đè được, kể cả với đúng image đó. Đây là cài đặt đúng cho production (tag `112791a` luôn là một image duy nhất), nên phải sửa script chứ không sửa repo: kiểm tra tag đã có trên ECR thì bỏ qua bước build. Thêm vào hàm `image`, ngay sau dòng lấy `repo`:

```bash
  # Repo đặt tag IMMUTABLE (Bài 38): đẩy lại một tag đã có sẽ bị từ chối, nên kiểm tra trước
  if aws ecr describe-images --repository-name todo-api --image-ids imageTag=$tag >/dev/null 2>&1; then
    log "$(printf '%-9s %-55s %4ss' image "todo-api:$tag đã có trên ECR, bỏ qua" $(( $(date +%s) - t )))"; return
  fi
```

Lần chạy thứ ba:

```text
$ bash tools/up.sh   # sau khi sửa bước image
[14:28:28] Bắt đầu dựng todo app, image tag 112791a
[14:28:35] network   No changes. Your infrastructure matches the configuration.    7s
[14:28:41] dynamodb  No changes. Your infrastructure matches the configuration.    6s
[14:28:46] config    No changes. Your infrastructure matches the configuration.    5s
[14:28:53] auth      No changes. Your infrastructure matches the configuration.    7s
[14:28:59] ecr       No changes. Your infrastructure matches the configuration.    6s
[14:29:00] image     todo-api:112791a đã có trên ECR, bỏ qua              1s
[14:29:08] ecs       No changes. Your infrastructure matches the configuration.    8s
[14:29:19] waf       No changes. Your infrastructure matches the configuration.   11s
[14:29:31] web       No changes. Your infrastructure matches the configuration.   11s
[14:29:39] backup    No changes. Your infrastructure matches the configuration.    8s
[14:29:39] Xong sau 71 giây
```

71 giây, không thay đổi gì. Bài học: script chỉ thật sự idempotent khi đã chạy lại ít nhất một lần; lỗi kiểu này không bao giờ lộ ra ở lần chạy đầu.

#### 4. Thử từ đầu tới cuối

Mở `https://todo.example.com` trên trình duyệt: frontend tĩnh từ S3 qua CloudFront gọi `/api/info` và hiện phiên bản API cùng tên máy của task (IP private trong subnet `10.0.10.0/24`):

![Trang todo app trên todo.example.com khi chưa đăng nhập: frontend phiên bản v4, nút Đăng nhập, dòng API 112791a chạy trên máy ip-10-0-10-76 trong subnet private](/assets/images/post_381/site-01-frontend.jpg)

Gọi API bằng `curl` qua CloudFront, rồi thử gọi thẳng ALB:

```text
# curl https://todo.example.com<đường dẫn>; kết quả rút gọn: đường dẫn, mã HTTP, body
/                  200   (trang HTML của frontend)
/api/info          200   {"version": "112791a", "host": "ip-10-0-11-31...", "arch": "aarch64",
                          "storage": "dynamodb", "auth": "cognito", "config": {"source": "parameter-store", ...}}
/api/auth-config   200   {"login_domain": "https://todo-lab-0ggb99.auth.ap-southeast-1.amazoncognito.com", ...}
/api/todos         401   {"error": "cần đăng nhập"}

$ curl -s -m 5 https://ecs.example.com/api/info
(không kết nối được sau 5 giây: security group của ALB chỉ nhận IP của CloudFront)
```

Hai request `/api/info` đi tới hai task khác nhau (`ip-10-0-11-31` và `ip-10-0-10-76`), ở hai AZ. Với người dùng đã đăng nhập, tôi lấy access token của hai người dùng thử bằng `initiate-auth` (luồng `USER_PASSWORD_AUTH` đã bật cho app client ở Bài 36; người dùng thật đăng nhập qua managed login):

```text
$ curl -s -X POST -H "Authorization: Bearer $LAN" -d '{"title":"Ôn lại Bài 51"}' $API/api/todos
{"id": "1797319536155-d96f7d", "title": "Ôn lại Bài 51", "created_at": 1797319536} [HTTP 201]
$ curl -s -X POST -H "Authorization: Bearer $MINH" -d '{"title":"Đăng ký thi SAA"}' $API/api/todos
{"id": "1797319536334-51f805", "title": "Đăng ký thi SAA", "created_at": 1797319536} [HTTP 201]
$ curl -s -H "Authorization: Bearer $LAN" $API/api/todos
[{"id": "1797319536155-d96f7d", "title": "Ôn lại Bài 51", "created_at": 1797319536}] [HTTP 200]
$ curl -s -H "Authorization: Bearer $MINH" $API/api/todos
[{"id": "1797319536334-51f805", "title": "Đăng ký thi SAA", "created_at": 1797319536}] [HTTP 200]
```

Mỗi người chỉ thấy todo của mình: app lấy `owner` từ claim `sub` của JWT đã kiểm chữ ký, không tin bất kỳ giá trị nào client gửi lên (Bài 36).

#### 5. Chi phí của kiến trúc này

Kiến trúc chạy đúng, nhưng xem kỹ hoá đơn sẽ thấy một điều bất ngờ:

| Thành phần | USD mỗi giờ | USD mỗi tháng (730 giờ) |
|---|---|---|
| 4 interface endpoint × 2 AZ (ECR API, ECR Docker, Logs, SSM) | 0,104 | khoảng 76 |
| ALB | khoảng 0,03 | khoảng 22 |
| 2 task Fargate ARM (0,25 vCPU, 0,5 GB) | khoảng 0,025 | khoảng 18 |
| WAF (web ACL + 5 rule) | | khoảng 10 |
| DynamoDB on-demand, S3, CloudFront, Cognito, Parameter Store | gần 0 ở lượng traffic của lab | gần 0 |
| **Tổng** | khoảng 0,16 + WAF | **khoảng 125** |

Hơn một nửa tiền là **interface endpoint**, thứ chỉ để task trong private subnet kéo image và ghi log mà không cần NAT Gateway. Với một app nhỏ, các lựa chọn khác rẻ hơn nhiều:

| Phương án | Chi phí mạng mỗi tháng | Đánh đổi |
|---|---|---|
| Interface endpoint (hiện tại) | khoảng 76 USD | Traffic tới dịch vụ AWS không ra Internet; đắt khi có nhiều endpoint × nhiều AZ |
| Một NAT Gateway | khoảng 43 USD + 0,059 USD mỗi GB | Một AZ là điểm lỗi đơn; hai NAT thì gấp đôi |
| Task ở public subnet, có IP public, SG chỉ nhận từ ALB | khoảng 7 USD (0,005 USD mỗi IPv4 mỗi giờ) | Task có IP public; SG vẫn chặn mọi kết nối vào trừ ALB |
| Serverless: Lambda + API Gateway (Bài 41–43) | Gần 0 ở traffic thấp | Giới hạn 15 phút, cold start; phải tách app theo kiểu Lambda |

Không có phương án đúng tuyệt đối: một hệ thống xử lý dữ liệu nhạy cảm có thể bắt buộc dùng endpoint, còn một todo app nội bộ thì phương án serverless (Bài 41–43 đã chạy được cùng API) chỉ tốn vài cent mỗi tháng. Đây đúng là kiểu câu hỏi của trụ cột chi phí: kiến trúc có trả tiền cho thứ mình không thật sự cần không.

#### 6. Soát kiến trúc bằng Well-Architected Tool

Bảng ở mục 2 là tự đánh giá. **AWS Well-Architected Tool** làm việc này có hệ thống hơn: khai báo workload, trả lời từng câu hỏi bằng cách chọn những thực hành đã làm, công cụ tính ra mức rủi ro và gợi ý việc cần làm. Tạo workload bằng CLI:

```bash
aws wellarchitected create-workload --workload-name todo-app \
  --description "Todo API (ECS Fargate) + frontend S3/CloudFront" \
  --environment PREPRODUCTION --aws-regions ap-southeast-1 \
  --lenses wellarchitected --review-owner "aws-lab" --tags Project=aws-lab
```

Trụ cột reliability có 13 câu hỏi. Tôi trả lời ba câu liên quan trực tiếp tới Bài 51 và bài này, chỉ chọn những thực hành đã làm thật:

| Câu hỏi | Đã chọn | Không chọn, vì sao |
|---|---|---|
| REL 9: How do you back up data? | Xác định dữ liệu cần backup; mã hoá backup; backup tự động | Khôi phục định kỳ để kiểm tra backup: mới làm một lần bằng tay ở Bài 51 |
| REL 11: How do you design your workload to withstand component failures? | Giám sát sức khoẻ thành phần; chuyển sang tài nguyên khoẻ; tự phục hồi | Gửi thông báo khi có sự cố: bản dựng này chưa có alarm gửi SNS (stack giám sát của Bài 47 viết cho Lambda) |
| REL 13: How do you plan for disaster recovery (DR)? | Định nghĩa RTO, RPO; dùng một chiến lược DR | Thử DR; quản lý cấu hình lệch ở Region DR; tự động khôi phục |

```bash
aws wellarchitected update-answer --workload-id $W --lens-alias wellarchitected \
  --question-id planning-for-recovery \
  --selected-choices rel_planning_for_recovery_objective_defined_recovery \
                     rel_planning_for_recovery_disaster_recovery \
  --notes "RTO 4 giờ, RPO 24 giờ; backup and restore. Chưa thử dựng lại ở Tokyo."
```

Kết quả:

```text
$ aws wellarchitected list-lens-review-improvements --workload-id $W --lens-alias wellarchitected \
    --pillar-id reliability --query "ImprovementSummaries[].[Risk,QuestionTitle]" --output text
HIGH	How do you plan for disaster recovery (DR)?
MEDIUM	How do you back up data?
MEDIUM	How do you design your workload to withstand component failures?

$ aws wellarchitected get-lens-review --workload-id $W --lens-alias wellarchitected \
    --query "LensReview.PillarReviewSummaries[?PillarId==\`reliability\`].RiskCounts"
[
    {
        "UNANSWERED": 10,
        "HIGH": 1,
        "MEDIUM": 2,
        "NONE": 0,
        "NOT_APPLICABLE": 0
    }
]
```

![Mục Next risk to address của workload todo-app: REL 13 How do you plan for disaster recovery, High risk, kèm ba việc nên làm: thử triển khai DR, quản lý cấu hình lệch ở Region DR, tự động khôi phục](/assets/images/post_381/console-01-wa-risk.jpg)

Câu DR bị xếp **high risk** dù đã có RTO, RPO và chiến lược: AWS coi một kế hoạch DR **chưa từng được thử** là rủi ro cao, vì nó thường hỏng đúng lúc cần. Nhìn lại mục 3.3, điều đó đúng với todo app: script chỉ mới chạy ở Singapore, ECR chưa có image ở Tokyo, chứng chỉ của ALB gắn với Region. Việc cần làm tiếp theo là chạy `up.sh` với `AWS_REGION=ap-northeast-1`, khôi phục bảng từ bản copy ở `todo-vault-dr`, đo RTO thật, và lặp lại định kỳ (game day).

Đây là giá trị chính của Well-Architected Tool: không phải chấm điểm, mà là bắt bạn trả lời thật lòng từng câu hỏi, và chỉ ra chỗ "tưởng là có" mà thật ra chưa.

#### 7. Kiểm tra

**Mức 1, tự kiểm tra bằng script.** `lab/full-52/check-52.sh` chỉ đọc, kiểm tra sáu điều của kiến trúc:

```text
$ bash lab/full-52/check-52.sh
PASS frontend qua CloudFront: HTTP 200
PASS API qua CloudFront: 112791a aarch64 dynamodb cognito
PASS gọi thẳng ALB không kết nối được (SG chỉ nhận CloudFront)
PASS ECS: 2	COMPLETED, task ở 2 AZ
PASS DynamoDB: PITR ENABLED, tag Backup=daily
PASS CloudFront gắn WAF: webacl/todo-web-acl
6 PASS, 0 FAIL
```

**Mức 2, tự làm lại.** Chạy `tools/up.sh` với `AWS_REGION=ap-northeast-1` (cần sửa các giá trị gắn với Singapore: tên AZ trong `infra/network`, Region trong provider của `backup`) và đo thời gian. Sửa script để chặn cả plan có `will be updated in-place` khi chạy trên môi trường production, và giải thích vì sao lần dựng đầu thì không cần.

**Mức 3, trả lời không cần console.** Nếu AZ `ap-southeast-1a` mất điện, thành phần nào của kiến trúc bị ảnh hưởng và hệ thống phản ứng thế nào? Vì sao interface endpoint là khoản tiền lớn nhất, và khi nào nó đáng tiền? Vì sao Well-Architected Tool xếp một kế hoạch DR chưa được thử vào high risk?

#### 8. Dọn tài nguyên

Gỡ theo thứ tự ngược lại lúc dựng; mỗi stack chạy `plan -destroy`, đọc số tài nguyên sẽ xoá (phải khớp với lúc tạo, không có `create` hay `update`), rồi apply đúng file plan:

```text
[14:36:57] web     Apply complete! Resources: 0 added, 0 changed, 22 destroyed.  248s
[14:37:05] waf     Apply complete! Resources: 0 added, 0 changed, 3 destroyed.    8s
[14:41:12] ecs     Error: deleting VPC Security Group Rule (sgr-0e681866448f1d9f2)  247s
[14:41:15] ecr     Apply complete! Resources: 0 added, 0 changed, 3 destroyed.    3s
[14:41:19] auth    Apply complete! Resources: 0 added, 0 changed, 9 destroyed.    4s
[14:41:21] config  Apply complete! Resources: 0 added, 0 changed, 3 destroyed.    2s
tổng 512s
[14:41:48] ecs     Apply complete! Resources: 0 added, 0 changed, 8 destroyed.  2s   (lần 2, -target 8 tài nguyên còn lại)
[14:44:07] network Apply complete! Resources: 0 added, 0 changed, 6 destroyed.  124s   (tắt 4 interface endpoint)
```

Hai điều xảy ra khi dọn:

- Lần đầu, stack `ecs` dừng giữa chừng với lỗi `dial tcp: lookup ec2.ap-southeast-1.amazonaws.com: no such host`: máy tôi mất DNS trong chốc lát, không phải lỗi của AWS. ALB, service, cluster đã xoá; còn 8 tài nguyên security group.
- Chạy lại `plan -destroy` thì lỗi khác: `reading ECR Repository (todo-api): couldn't find resource`. Stack `ecs` đọc repo ECR bằng data source, mà repo vừa bị xoá ở bước sau. Vì 8 tài nguyên còn lại không phụ thuộc vào repo, tôi dùng `-target` cho đúng 8 tài nguyên đó. Bài học: data source giữa các stack tạo phụ thuộc ngầm; xoá stack bị phụ thuộc trước thì stack phụ thuộc vào nó không còn plan được.

Stack `network` quay về cấu hình nền (chỉ còn gateway endpoint, miễn phí). Bảng `todos` và stack `backup` giữ lại cho phần khôi phục ở Tokyo của Bài 51, xoá ở cuối batch. Workload trên Well-Architected Tool xoá bằng `aws wellarchitected delete-workload`.

#### Tóm tắt

- Todo app hoàn chỉnh gồm chín stack Terraform: mạng, DynamoDB, Parameter Store, Cognito, ECR, ECS sau ALB, WAF, CloudFront với frontend S3, AWS Backup. Một request đi qua Route 53, CloudFront và WAF, ALB chỉ nhận CloudFront, task Fargate trong private subnet, DynamoDB qua gateway endpoint.
- Script dựng lại phải theo thứ tự phụ thuộc, apply đúng file plan đã kiểm tra, và dừng khi plan muốn xoá hay thay thế tài nguyên. Script chỉ thật sự idempotent khi đã chạy lại được: tag ECR bất biến làm lần chạy thứ hai thất bại.
- Script tạo 73 tài nguyên trong khoảng 11 phút, phần lớn là chờ chứng chỉ, ALB, CloudFront. Với IaC, phần hạ tầng của RTO chỉ còn vài chục phút; dữ liệu và con người mới là phần dài.
- Well-Architected Framework có sáu trụ cột: vận hành, bảo mật, độ tin cậy, hiệu năng, chi phí, bền vững. Bốn domain của SAA-C03 trùng với bốn trụ cột ở giữa.
- Soát chi phí cho thấy interface endpoint chiếm hơn một nửa tiền của kiến trúc này; với app nhỏ, task ở public subnet hoặc phiên bản serverless rẻ hơn nhiều.
- Well-Architected Tool xếp kế hoạch DR chưa từng được thử vào high risk: việc còn thiếu của todo app là dựng lại thật ở Tokyo và lặp lại định kỳ.

#### Góc ôn thi SAA

| Đề nói | Nghĩ ngay tới |
|---|---|
| Đánh giá kiến trúc theo thực hành tốt của AWS, tìm rủi ro | Well-Architected Framework, Well-Architected Tool |
| Sáu trụ cột | Operational excellence, security, reliability, performance efficiency, cost optimization, sustainability |
| Chỉ CloudFront được gọi ALB | Security group dùng managed prefix list của CloudFront, cộng header bí mật kiểm ở listener rule |
| Dựng lại hạ tầng giống hệt ở Region khác | IaC (CloudFormation, Terraform), StackSets cho nhiều tài khoản và Region |
| Image container có sẵn ở Region DR | ECR cross-Region replication |
| Task trong private subnet kéo image mà không có NAT | Interface endpoint cho ECR API, ECR Docker, cộng gateway endpoint S3 (layer image nằm trên S3) |
| Giảm chi phí mạng cho container nhỏ | So interface endpoint, NAT Gateway, task có IP public; hoặc chuyển sang serverless |
| Kế hoạch DR có nhưng chưa từng thử | Rủi ro cao; tổ chức game day, thử khôi phục định kỳ |

#### Câu hỏi ôn tập

**1.** Một kiến trúc có CloudFront trước ALB. Đội bảo mật phát hiện vẫn có người gọi thẳng DNS của ALB để né WAF gắn ở CloudFront. Sửa thế nào?

<details markdown="1"><summary>Đáp án</summary>
Hai lớp: security group của ALB chỉ cho phép inbound từ managed prefix list `com.amazonaws.global.cloudfront.origin-facing`, nên kết nối từ nơi khác không tới được ALB; và CloudFront gắn một header bí mật vào request gửi origin, listener rule của ALB chỉ forward request có đúng header, còn lại trả 403 (vì prefix list chung cho mọi distribution, kể cả của người khác). Cũng có thể gắn thêm WAF vào chính ALB. Mới hơn, CloudFront VPC origins cho phép đặt ALB trong private subnet, hoàn toàn không có IP public.
</details>

**2.** Vì sao một script dựng hạ tầng nên chạy `terraform apply <file plan>` thay vì `terraform apply -auto-approve`?

<details markdown="1"><summary>Đáp án</summary>
`apply -auto-approve` lập plan mới và áp ngay, không ai kịp xem; nếu hạ tầng hoặc code vừa đổi, plan đó có thể xoá hay thay thế tài nguyên (database, bảng). Lưu plan ra file, kiểm tra nó (bằng người hoặc bằng quy tắc như "không có destroy, không có replace"), rồi apply đúng file đó đảm bảo thứ được áp chính là thứ đã được kiểm tra. Terraform từ chối apply file plan đã cũ nếu state đổi sau khi lập plan.
</details>

**3.** Kiến trúc trong bài có chịu được mất một AZ không? Thành phần nào cần xem lại?

<details markdown="1"><summary>Đáp án</summary>
Phần lớn có: ALB và service ECS trải trên hai AZ, auto scaling giữ tối thiểu 2 task và thay task hỏng ở AZ còn lại; DynamoDB, S3, Cognito, Parameter Store là dịch vụ cấp Region, tự chép nhiều AZ; CloudFront và WAF là dịch vụ toàn cầu. Interface endpoint cũng có ENI ở cả hai AZ. Điểm cần xem lại là năng lực: khi một AZ mất, toàn bộ tải dồn sang task ở AZ còn lại, nên tối thiểu 2 task (mỗi AZ một) có thể không đủ trong lúc auto scaling thêm task.
</details>

**4.** Một startup chạy API nhỏ trên ECS Fargate trong private subnet với 5 interface endpoint ở 3 AZ, chi phí endpoint gấp ba chi phí compute. Traffic thấp, không có yêu cầu tuân thủ đặc biệt. Đề xuất cách giảm chi phí nào?

<details markdown="1"><summary>Đáp án</summary>
5 endpoint × 3 AZ × khoảng 0,013 USD mỗi giờ là khoảng 140 USD mỗi tháng. Các phương án: giảm số AZ có endpoint (đánh đổi độ sẵn sàng); dùng một NAT Gateway thay endpoint (khoảng 43 USD cộng phí dữ liệu, nhưng là điểm lỗi đơn); đặt task ở public subnet có IP public với security group chỉ nhận từ ALB (vài USD); hoặc chuyển API sang Lambda và API Gateway, gần như 0 ở traffic thấp. Giữ gateway endpoint cho S3 và DynamoDB vì nó miễn phí.
</details>

**5.** Trụ cột nào của Well-Architected Framework được thêm sau cùng, và một việc cụ thể trong todo app đóng góp cho trụ cột đó?

<details markdown="1"><summary>Đáp án</summary>
Sustainability (bền vững), thêm năm 2021. Trong todo app: chạy task trên Graviton (ARM64), tốn ít năng lượng hơn cho cùng lượng việc; auto scaling giữ số task theo tải thay vì luôn chạy ở mức tối đa; lifecycle xoá dữ liệu và image cũ không cần thiết (Bài 25, 38).
</details>

Bài 53 chuyển sang ôn thi: bản đồ từ khoá trong đề dẫn tới dịch vụ nào, và các cặp dịch vụ hay bị đặt cạnh nhau để đánh lừa.
