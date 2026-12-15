---
layout: post
title:  "378. AWS cho backend developer (Bài 49: CI/CD với GitHub Actions và OIDC: build image, deploy ECS, đưa frontend lên S3, và CodePipeline cho đề thi)."
date:   2026-11-30 16:00:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, GitHub Actions, OIDC, ECS, CI/CD]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 49
---
Từ Bài 38 tới nay, mỗi lần đổi code của todo API tôi đều làm cùng một chuỗi việc trên máy: build image, đẩy lên ECR, sửa tag trong `terraform.tfvars`, chạy `terraform apply` rồi chờ ECS thay task. Làm tay như vậy chậm, dễ quên một bước, và chỉ người có quyền admin trên máy mình mới deploy được. **CI/CD** (Continuous Integration / Continuous Delivery) chuyển chuỗi việc đó cho một hệ thống tự động: mỗi lần code được push lên nhánh chính, pipeline tự build, kiểm tra và deploy.

Bài này dùng **GitHub Actions** làm pipeline. Câu hỏi quan trọng nhất là: workflow chạy trên máy của GitHub lấy quyền AWS ở đâu? Cách cũ là tạo một IAM user, sinh access key rồi lưu vào GitHub Secrets; key đó sống mãi, ai lấy được là dùng được từ bất kỳ đâu. Cách đúng là **OIDC**: GitHub cấp cho mỗi lần chạy một token có chữ ký, AWS kiểm tra token và trả về credential tạm thời của một IAM role, hết hạn sau một giờ. Không có secret nào phải lưu.

> **Trong bài này**
> - **Bạn sẽ làm được:** khai báo GitHub là OIDC identity provider trong IAM; tạo role chỉ cho workflow của một repo, một nhánh assume; viết workflow build image Docker, đẩy lên ECR, đăng ký task definition mới và deploy lên ECS, có smoke test; viết workflow đưa trang tĩnh lên S3 và xoá cache CloudFront; thấy role từ chối nhánh khác; xử lý hai lỗi thật gặp trong lab (định dạng `sub` mới của GitHub, image sai kiến trúc CPU).
> - **Thời gian:** khoảng 2 giờ.
> - **Chi phí:** khoảng 0,3 USD cho ALB, Fargate và VPC endpoint trong vài giờ. GitHub Actions miễn phí 2.000 phút mỗi tháng cho repo private của tài khoản Free; mỗi lần deploy tốn khoảng 1–3 phút.
> - **Cần có:** stack `infra/network`, `infra/ecr`, `infra/config`, bảng DynamoDB `todos` (Bài 32), bucket state từ Bài 48; một tài khoản GitHub.
> - **Đề thi SAA-C03:** đề không hỏi GitHub Actions, nhưng hỏi bộ công cụ CI/CD của AWS (CodePipeline, CodeBuild, CodeDeploy), các kiểu deploy (rolling, blue/green, canary) và nguyên tắc dùng role với credential tạm thời thay vì access key dài hạn. Mục 8 tóm tắt phần này.

> **Thuật ngữ trong bài**
> - **Workflow**: file YAML trong `.github/workflows/` mô tả khi nào chạy (`on`) và chạy gì (`jobs`, `steps`).
> - **Runner**: máy ảo chạy job; GitHub-hosted runner là máy GitHub cấp, dùng xong là xoá.
> - **OIDC (OpenID Connect)**: chuẩn để một bên (GitHub) phát token có chữ ký chứng minh danh tính, bên kia (AWS STS) kiểm tra token đó.
> - **Claim**: một trường trong token, ví dụ `sub` (chủ thể: repo nào, nhánh nào), `aud` (token dành cho ai).
> - **Smoke test**: kiểm tra nhanh sau deploy xem ứng dụng có chạy không, trước khi coi là thành công.

#### 1. OIDC: GitHub chứng minh danh tính, AWS cấp credential tạm thời

Luồng nhận quyền của một job có bốn bước:

1. Job xin GitHub một **OIDC token** (JWT). Job chỉ xin được khi workflow cấp quyền `id-token: write`.
2. Token được GitHub ký và chứa các claim mô tả job: `iss = https://token.actions.githubusercontent.com`, `aud = sts.amazonaws.com`, `sub = repo:<owner>/<repo>:ref:refs/heads/main`, cùng `repository`, `ref`, `sha`, `workflow`, `actor`...
3. Job gọi `sts:AssumeRoleWithWebIdentity` với token và ARN role. STS kiểm tra chữ ký bằng khoá công khai của GitHub (lấy từ issuer), kiểm tra token còn hạn, rồi đánh giá **trust policy** của role với các claim.
4. Nếu trust policy cho phép, STS trả access key, secret key và session token tạm thời (mặc định 1 giờ). Action `aws-actions/configure-aws-credentials` đặt chúng vào biến môi trường cho các step sau.

| | Access key của IAM user lưu trong GitHub Secrets | OIDC + IAM role |
|---|---|---|
| Thời hạn | Tới khi có người xoá hay xoay vòng key | Mỗi lần chạy một bộ credential, hết hạn sau tối đa vài giờ |
| Bị lộ thì sao | Dùng được từ bất kỳ đâu cho tới khi bị thu hồi | Hết hạn nhanh; token OIDC chỉ dùng được vài phút |
| Giới hạn ai dùng | Ai đọc được secret (mọi workflow trong repo) | Trust policy chọn đúng repo, nhánh, môi trường |
| Quản lý | Phải xoay vòng key định kỳ | Không có secret nào |

Đây chính là nguyên tắc đề SAA nhắc đi nhắc lại: dùng role và credential tạm thời, không nhúng access key dài hạn vào ứng dụng hay pipeline. EC2 instance profile (Bài 10), task role của ECS (Bài 39), execution role của Lambda (Bài 41) và OIDC ở đây đều là cùng một ý tưởng.

#### 2. Phía AWS: identity provider, role và quyền

Stack `infra/cicd` (state trên S3, key `cicd/terraform.tfstate`) gồm bốn phần: OIDC provider, role cho GitHub, bucket S3 và distribution CloudFront cho trang tĩnh, và quyền của role.

##### 2.1. OIDC provider và trust policy

```hcl
resource "aws_iam_openid_connect_provider" "github" {
  url            = "https://token.actions.githubusercontent.com"
  client_id_list = ["sts.amazonaws.com"]
  # Từ 2023, IAM tự kiểm tra chứng chỉ của GitHub qua CA tin cậy; không cần khai thumbprint
}

data "aws_iam_policy_document" "github_trust" {
  statement {
    actions = ["sts:AssumeRoleWithWebIdentity"]
    principals {
      type        = "Federated"
      identifiers = [aws_iam_openid_connect_provider.github.arn]
    }
    # Token phải được cấp cho AWS STS
    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:aud"
      values   = ["sts.amazonaws.com"]
    }
    # Và chỉ workflow chạy trên nhánh main của đúng repo này.
    # Repo tạo sau 15/07/2026 dùng subject bất biến: tên kèm ID số của owner và repo,
    # nên một repo khác đặt lại cùng tên (sau khi repo cũ bị xoá hay đổi tên) không khớp được.
    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:sub"
      values   = ["repo:${local.repo_subject}:ref:refs/heads/${var.github_branch}"]
    }
  }
}

resource "aws_iam_role" "deploy" {
  name                 = "todo-github-deploy"
  assume_role_policy   = data.aws_iam_policy_document.github_trust.json
  max_session_duration = 3600
}
```

- **OIDC provider** báo cho IAM biết tài khoản này tin token do `token.actions.githubusercontent.com` phát, với audience `sts.amazonaws.com`. Mỗi tài khoản chỉ có một provider cho mỗi issuer; mọi role dành cho GitHub dùng chung nó. Trước đây phải khai thêm thumbprint chứng chỉ TLS của GitHub; nay IAM tự kiểm tra chứng chỉ qua các CA tin cậy, thumbprint không còn cần.
- **Trust policy** là phần quyết định. `aud` bảo đảm token được cấp để dùng với AWS. `sub` chọn repo và nhánh. Nếu bỏ điều kiện `sub`, **mọi repo trên GitHub**, của bất kỳ ai, đều assume được role này, vì ai cũng xin được token từ cùng issuer. Đây là lỗi cấu hình hay gặp nhất với OIDC.
- Dùng `StringEquals` cho một nhánh cụ thể. `StringLike` với `repo:<owner>/<repo>:*` cho phép mọi nhánh, mọi pull request của repo, nghĩa là ai mở được pull request là deploy được production.

Giá trị `local.repo_subject` sẽ được giải thích ở mục 4: lần đầu tôi viết `repo:<owner>/aws-todo-lab` và cả nhánh `main` cũng bị từ chối.

##### 2.2. Quyền của role

```hcl
data "aws_iam_policy_document" "deploy" {
  statement {
    sid       = "EcrLogin"
    actions   = ["ecr:GetAuthorizationToken"]
    resources = ["*"] # API này không gắn với repo cụ thể
  }
  statement {
    sid = "EcrPush"
    actions = ["ecr:BatchCheckLayerAvailability", "ecr:InitiateLayerUpload", "ecr:UploadLayerPart",
    "ecr:CompleteLayerUpload", "ecr:PutImage", "ecr:BatchGetImage", "ecr:DescribeImages"]
    resources = [data.aws_ecr_repository.todo_api.arn]
  }
  statement {
    sid       = "EcsTaskDefinition"
    actions   = ["ecs:DescribeTaskDefinition", "ecs:RegisterTaskDefinition"]
    resources = ["*"] # hai API này không hỗ trợ giới hạn theo resource
  }
  statement {
    sid       = "EcsService"
    actions   = ["ecs:UpdateService", "ecs:DescribeServices"]
    resources = ["arn:aws:ecs:${var.region}:${data.aws_caller_identity.me.account_id}:service/todo/todo-api"]
  }
  statement {
    sid       = "PassTaskRoles" # task definition mới vẫn dùng hai role cũ của ECS
    actions   = ["iam:PassRole"]
    resources = ["arn:aws:iam::${data.aws_caller_identity.me.account_id}:role/todo-ecs-*"]
    condition {
      test     = "StringEquals"
      variable = "iam:PassedToService"
      values   = ["ecs-tasks.amazonaws.com"]
    }
  }
  statement {
    sid       = "SiteBucket"
    actions   = ["s3:ListBucket", "s3:PutObject", "s3:DeleteObject"]
    resources = [aws_s3_bucket.site.arn, "${aws_s3_bucket.site.arn}/*"]
  }
  statement {
    sid       = "SiteInvalidation"
    actions   = ["cloudfront:CreateInvalidation", "cloudfront:GetInvalidation"]
    resources = [aws_cloudfront_distribution.site.arn]
  }
}
```

| Statement | Vì sao cần, vì sao giới hạn như vậy |
|---|---|
| `EcrLogin` | `docker login` cần token của ECR; API này không gắn với repository nên resource phải là `*` |
| `EcrPush` | Đẩy layer và manifest, chỉ vào repository `todo-api` |
| `EcsTaskDefinition` | Đọc task definition hiện tại và đăng ký revision mới; hai API này không hỗ trợ giới hạn theo resource |
| `EcsService` | `UpdateService` chỉ trên đúng service `todo/todo-api` |
| `PassTaskRoles` | Task definition mới vẫn mang execution role và task role của Bài 39; đăng ký nó cần `iam:PassRole`, giới hạn vào role `todo-ecs-*` và chỉ cho dịch vụ ECS tasks |
| `SiteBucket`, `SiteInvalidation` | Ghi, xoá object trong bucket trang tĩnh; xoá cache của đúng một distribution |

Role không có quyền đổi IAM, VPC hay ALB: pipeline chỉ thay **code** (image, file tĩnh). Hạ tầng vẫn do Terraform quản lý, chạy bởi người có quyền cao hơn. Tách như vậy giới hạn thiệt hại nếu workflow bị lợi dụng. `iam:PassRole` là quyền đáng chú ý: không có điều kiện, role có thể gắn một role mạnh hơn (ví dụ role admin) vào task, rồi chạy task đó để leo quyền.

##### 2.3. Trang tĩnh

Bucket `todo-site-...` là private, chỉ CloudFront đọc được qua Origin Access Control (như Bài 26). Distribution có hai origin: S3 cho trang, và `ecs.example.com` (ALB của ECS, Bài 40) cho đường dẫn `/api/*`, nên trang gọi `fetch("/api/info")` cùng domain, không cần CORS.

```text
$ terraform -chdir=infra/cicd apply
Apply complete! Resources: 9 added, 0 changed, 0 destroyed.
distribution_id = "E19QLTVGT598O4"
role_arn = "arn:aws:iam::111122223333:role/todo-github-deploy"
site_bucket = "todo-site-bcl0kp"
site_url = "https://d1es6r8thq0o8s.cloudfront.net"
```

Distribution mất 2 phút 52 giây để tạo xong.

#### 3. Phía GitHub: repo và workflow

Repo private `aws-todo-lab` chỉ chứa ba thứ: `api/` (code và Dockerfile của todo API, như Bài 38), `site/index.html` (một trang trạng thái nhỏ gọi `/api/info`), và `.github/workflows/`. Không có secret nào trong repo hay trong GitHub Secrets.

##### 3.1. Workflow deploy API

```yaml
# Build image todo-api, đẩy lên ECR, deploy lên ECS service todo-api
name: deploy-api

on:
  push:
    branches: [main]
    paths: ["api/**", ".github/workflows/deploy-api.yml"]
  workflow_dispatch:

permissions:
  id-token: write # cho phép job xin OIDC token của GitHub
  contents: read

# Hai lần push liên tiếp: lần sau chờ lần trước deploy xong, không chạy chồng lên nhau
concurrency:
  group: deploy-api
  cancel-in-progress: false

env:
  AWS_REGION: ap-southeast-1
  REGISTRY: 111122223333.dkr.ecr.ap-southeast-1.amazonaws.com
  REPOSITORY: todo-api
  CLUSTER: todo
  SERVICE: todo-api
  API_URL: https://ecs.example.com

jobs:
  deploy:
    # Task ECS chạy ARM64 (Graviton): build trên runner ARM để image đúng kiến trúc
    runs-on: ubuntu-24.04-arm
    timeout-minutes: 20
    steps:
      - uses: actions/checkout@v5

      - name: Nhận quyền AWS qua OIDC
        uses: aws-actions/configure-aws-credentials@v6
        with:
          role-to-assume: arn:aws:iam::111122223333:role/todo-github-deploy
          aws-region: ap-southeast-1

      - name: Ai đang gọi AWS
        run: aws sts get-caller-identity --query Arn --output text

      - name: Build và đẩy image lên ECR
        run: |
          TAG=${GITHUB_SHA::7}
          echo "TAG=$TAG" >> "$GITHUB_ENV"
          echo "Runner: $(uname -m)"
          aws ecr get-login-password | docker login --username AWS --password-stdin "$REGISTRY"
          docker build --build-arg APP_VERSION="$TAG" -t "$REGISTRY/$REPOSITORY:$TAG" api
          docker push "$REGISTRY/$REPOSITORY:$TAG"

      - name: Đăng ký task definition mới với image vừa build
        run: |
          STATUS=$(aws ecs describe-services --cluster "$CLUSTER" --services "$SERVICE" \
                     --query "services[0].status" --output text 2>/dev/null || true)
          if [ "$STATUS" != "ACTIVE" ]; then
            echo "::notice::Service $SERVICE chưa có, chỉ đẩy image $TAG"
            echo "SKIP_DEPLOY=1" >> "$GITHUB_ENV"; exit 0
          fi
          # Lấy task definition đang chạy, chỉ thay image, bỏ các trường chỉ-đọc
          aws ecs describe-task-definition --task-definition "$SERVICE" --query taskDefinition --output json \
            | jq --arg img "$REGISTRY/$REPOSITORY:$TAG" '.containerDefinitions[0].image = $img
                | del(.taskDefinitionArn, .revision, .status, .requiresAttributes, .compatibilities,
                      .registeredAt, .registeredBy, .deregisteredAt)' > td.json
          TD=$(aws ecs register-task-definition --cli-input-json file://td.json \
                 --query taskDefinition.taskDefinitionArn --output text)
          echo "TD=$TD" >> "$GITHUB_ENV"
          echo "Task definition mới: $TD"

      - name: Deploy và chờ rollout xong
        if: env.SKIP_DEPLOY != '1'
        run: |
          DEP=$(aws ecs update-service --cluster "$CLUSTER" --service "$SERVICE" --task-definition "$TD" \
                  --query "service.deployments[?status=='PRIMARY'] | [0].id" --output text)
          echo "Deployment $DEP"
          # Chờ chính deployment này kết thúc: COMPLETED (thành công) hoặc FAILED (circuit breaker đã rollback).
          # services-stable không đủ: nó có thể trả về trước khi rolloutState đổi sang COMPLETED.
          for i in $(seq 1 60); do
            STATE=$(aws ecs describe-services --cluster "$CLUSTER" --services "$SERVICE" \
                      --query "services[0].deployments[?id=='$DEP'] | [0].rolloutState" --output text)
            echo "$(date -u +%T) $STATE"
            case "$STATE" in
              COMPLETED) exit 0 ;;
              FAILED|None) echo "::error::Deploy $DEP thất bại, circuit breaker đã quay về bản trước"; exit 1 ;;
            esac
            sleep 15
          done
          echo "::error::Quá 15 phút mà deploy chưa xong"; exit 1

      - name: Smoke test
        if: env.SKIP_DEPLOY != '1'
        run: |
          VERSION=$(curl -sf "$API_URL/api/info" | jq -r .version)
          echo "API trả về version $VERSION"
          test "$VERSION" = "$TAG"
```

Những điểm cần hiểu:

- **`on`**: chạy khi có push lên `main` mà thay đổi nằm trong `api/` hoặc chính file workflow; `workflow_dispatch` thêm nút "Run workflow" để chạy tay. Sửa README thì không deploy.
- **`permissions`**: `id-token: write` là điều kiện bắt buộc để xin OIDC token. `contents: read` đủ để checkout. Khai báo `permissions` ở mức workflow cũng thu hẹp quyền của `GITHUB_TOKEN` (token GitHub cấp sẵn cho job) xuống mức tối thiểu.
- **`concurrency`**: hai lần push sát nhau sẽ xếp hàng, không deploy chồng lên nhau. `cancel-in-progress: false` vì huỷ một deploy đang chạy dở có thể để service ở trạng thái lửng.
- **Tag image là mã commit** (`${GITHUB_SHA::7}`), không dùng `latest`. Repository ECR đặt `IMMUTABLE` từ Bài 38, nên mỗi tag ứng với đúng một bản build, và nhìn tag là biết image build từ commit nào.
- **Task definition mới**: workflow lấy revision đang dùng, chỉ thay `image`, bỏ các trường chỉ đọc (`revision`, `status`...) rồi đăng ký revision mới. Mọi cấu hình khác (CPU, role, biến môi trường, log) vẫn do Terraform quản lý. GitHub có sẵn action `amazon-ecs-render-task-definition` và `amazon-ecs-deploy-task-definition` làm việc này; tôi viết bằng AWS CLI để thấy rõ từng API được gọi.
- **Chờ đúng deployment này kết thúc**: `update-service` trả về ID của deployment mới; workflow hỏi `rolloutState` của deployment đó mỗi 15 giây cho tới khi là `COMPLETED`. Nếu task mới không khoẻ, circuit breaker (Bài 40) rollback về revision cũ và deployment mới chuyển `FAILED`, job báo lỗi. Bản đầu tiên của bước này dùng `aws ecs wait services-stable` và đã báo lỗi sai, mục 6 kể lại.
- **Smoke test** gọi `/api/info` qua domain thật và so `version` với tag vừa build. Job chỉ xanh khi bản mới thật sự trả lời.
- Khi service chưa tồn tại (lần chạy đầu tiên, trước khi Terraform tạo service), workflow chỉ đẩy image và ghi một `notice`.

##### 3.2. Workflow deploy trang tĩnh

```yaml
# Đưa trang tĩnh lên S3 và xoá cache CloudFront
name: deploy-site

on:
  push:
    branches: [main]
    paths: ["site/**", ".github/workflows/deploy-site.yml"]
  workflow_dispatch:

permissions:
  id-token: write
  contents: read

env:
  BUCKET: todo-site-bcl0kp
  DISTRIBUTION: E19QLTVGT598O4

jobs:
  deploy:
    runs-on: ubuntu-24.04
    timeout-minutes: 10
    steps:
      - uses: actions/checkout@v5

      - uses: aws-actions/configure-aws-credentials@v6
        with:
          role-to-assume: arn:aws:iam::111122223333:role/todo-github-deploy
          aws-region: ap-southeast-1

      - name: Ghi mã commit vào trang
        run: sed -i "s/__BUILD__/${GITHUB_SHA::7}/" site/index.html

      - name: Đồng bộ lên S3
        run: aws s3 sync site/ "s3://$BUCKET/" --delete

      - name: Xoá cache CloudFront của index.html
        run: |
          ID=$(aws cloudfront create-invalidation --distribution-id "$DISTRIBUTION" \
                 --paths "/index.html" "/" --query Invalidation.Id --output text)
          aws cloudfront wait invalidation-completed --distribution-id "$DISTRIBUTION" --id "$ID"
          echo "Invalidation $ID xong"
```

`aws s3 sync --delete` chỉ tải lên file đã thay đổi và xoá trên S3 những file không còn trong repo. CloudFront vẫn giữ bản cũ trong cache cho tới khi hết TTL, nên workflow tạo **invalidation** cho `index.html` và `/`. Mỗi tháng 1.000 đường dẫn invalidation đầu tiên miễn phí. Với trang có nhiều file JS, CSS, cách tốt hơn là đặt mã hash vào tên file (`app.3f9c1.js`) và cache lâu dài, chỉ invalidate `index.html`.

##### 3.3. Workflow thử quyền trên nhánh khác

```yaml
# Thử OIDC trên mọi nhánh: role chỉ tin nhánh main
name: whoami

on:
  push:
    branches-ignore: [main]
  workflow_dispatch:

permissions:
  id-token: write
  contents: read

jobs:
  whoami:
    runs-on: ubuntu-24.04
    steps:
      - uses: aws-actions/configure-aws-credentials@v6
        with:
          role-to-assume: arn:aws:iam::111122223333:role/todo-github-deploy
          aws-region: ap-southeast-1
      - run: aws sts get-caller-identity --query Arn --output text
```

Workflow này chạy trên mọi nhánh trừ `main`, để kiểm tra role thật sự từ chối nhánh khác.

#### 4. Lần chạy đầu tiên: role từ chối cả nhánh `main`

Tôi push nhánh `try-oidc` trước. Workflow `whoami` chạy và bị từ chối, đúng như mong đợi:

![Job whoami trên nhánh try-oidc thất bại: action configure-aws-credentials thử AssumeRoleWithWebIdentity 12 lần, lần nào cũng Not authorized, rồi dừng với lỗi Could not assume role with OIDC](/assets/images/post_378/console-01-oidc-denied.jpg)

```text
# Workflow whoami, run #1, nhánh try-oidc (job log, GitHub Actions)
Run aws-actions/configure-aws-credentials@v6
Assuming role with OIDC
Retry AssumeRole: attempt 1 of 12 failed: Could not assume role with OIDC: Not authorized to perform sts:AssumeRoleWithWebIdentity. Retrying after 24ms.
Assuming role with OIDC
Retry AssumeRole: attempt 2 of 12 failed: Could not assume role with OIDC: Not authorized to perform sts:AssumeRoleWithWebIdentity. Retrying after 32ms.
...
Retry AssumeRole: attempt 12 of 12 failed: Could not assume role with OIDC: Not authorized to perform sts:AssumeRoleWithWebIdentity. Retrying after 37952ms.
Retry AssumeRole: reached max retries (12); giving up.
Error: Could not assume role with OIDC: Not authorized to perform sts:AssumeRoleWithWebIdentity
# job: failed in 27s
```

Action thử lại 12 lần với thời gian chờ tăng dần, vì lỗi này đôi khi chỉ là tạm thời (IAM vừa đổi trust policy chưa kịp lan ra mọi nơi). Ở đây là từ chối thật, nên 12 lần đều thất bại.

Sau đó tôi push nhánh `main` và chạy `deploy-api`, `deploy-site` bằng nút "Run workflow". Push không tự kích hoạt hai workflow này: nhánh `main` mới trỏ vào đúng commit đã có trên nhánh `try-oidc`, nên với bộ lọc `paths`, GitHub không thấy file nào thay đổi. Kết quả khiến tôi bất ngờ:

```text
# Workflow deploy-api, run #1 (workflow_dispatch trên main), step "Nhận quyền AWS qua OIDC" (1m 6s)
Run aws-actions/configure-aws-credentials@v6
Assuming role with OIDC
Retry AssumeRole: attempt 1 of 12 failed: Could not assume role with OIDC: Not authorized to perform sts:AssumeRoleWithWebIdentity. Retrying after 24ms.
...
Error: Could not assume role with OIDC: Not authorized to perform sts:AssumeRoleWithWebIdentity
```

Nhánh `main` cũng bị từ chối. Thông báo lỗi của STS không nói điều kiện nào không khớp; để biết, tôi xem sự kiện `AssumeRoleWithWebIdentity` trong CloudTrail, nơi ghi lại claim `sub` thật mà GitHub gửi:

```text
$ aws cloudtrail lookup-events --lookup-attributes AttributeKey=EventName,AttributeValue=AssumeRoleWithWebIdentity ...
# số sự kiện | lần đầu | lần cuối (UTC) | kết quả | userIdentity.userName (claim sub)
12 17:11:52 17:12:12 AccessDenied repo:<owner>@<owner-id>/aws-todo-lab@<repo-id>:ref:refs/heads/try-oidc
24 17:14:04 17:15:09 AccessDenied repo:<owner>@<owner-id>/aws-todo-lab@<repo-id>:ref:refs/heads/main
5 17:16:16 17:29:48 OK repo:<owner>@<owner-id>/aws-todo-lab@<repo-id>:ref:refs/heads/main

# Một sự kiện thành công, các trường chính:
{
  "eventSource": "sts.amazonaws.com",
  "userIdentity.type": "WebIdentityUser",
  "userIdentity.identityProvider": "arn:aws:iam::111122223333:oidc-provider/token.actions.githubusercontent.com",
  "requestParameters.roleArn": "arn:aws:iam::111122223333:role/todo-github-deploy",
  "requestParameters.roleSessionName": "GitHubActions",
  "requestParameters.durationSeconds": 3600,
  "responseElements.audience": "sts.amazonaws.com",
  "responseElements.provider": "arn:aws:iam::111122223333:oidc-provider/token.actions.githubusercontent.com",
  "responseElements.credentials.expiration": "2026-12-14T18:29:48Z",
  "eventTime": "2026-12-14T17:29:48Z"
}
```

Claim `sub` không phải `repo:<owner>/aws-todo-lab:ref:refs/heads/main` như tài liệu cũ và rất nhiều bài hướng dẫn viết, mà có thêm **ID số của owner và repo**: `repo:<owner>@<owner-id>/aws-todo-lab@<repo-id>:ref:refs/heads/main`. Đây là định dạng "immutable subject" GitHub công bố năm 2026: repo tạo sau ngày 15/07/2026 mặc định dùng định dạng mới, repo cũ giữ định dạng cũ trừ khi chủ repo chọn chuyển.

Lý do thay đổi là một lỗ hổng có thật với định dạng cũ: claim chỉ chứa **tên**. Nếu tổ chức `acme` đổi tên hay xoá repo `deploy`, người khác có thể tạo lại `acme/deploy` (hoặc chiếm tên tổ chức đã bỏ) và xin được token có `sub` y hệt, khớp với trust policy cũ trên AWS. ID số được cấp một lần và không bao giờ dùng lại, nên subject có ID chỉ khớp với đúng repo ban đầu.

Sửa trust policy theo định dạng mới. Hai ID lấy từ chính sự kiện CloudTrail ở trên, hoặc từ API của GitHub (`GET /repos/<owner>/<repo>` trả về `id` và `owner.id`):

```hcl
locals {
  owner        = split("/", var.github_repo)[0]
  repo         = split("/", var.github_repo)[1]
  repo_subject = "${local.owner}@${var.github_owner_id}/${local.repo}@${var.github_repo_id}"
}
```

```text
$ terraform -chdir=infra/cicd plan
  ~ "token.actions.githubusercontent.com:sub" = "repo:<owner>/aws-todo-lab:ref:refs/heads/main" -> "repo:<owner>@<owner-id>/aws-todo-lab@<repo-id>:ref:refs/heads/main"
Plan: 0 to add, 1 to change, 0 to destroy.
```

Bảng CloudTrail cho thấy cả câu chuyện: 12 lần bị từ chối trên nhánh `try-oidc`, 24 lần bị từ chối trên `main` (12 lần cho mỗi workflow, trước khi sửa), rồi 5 lần thành công sau khi sửa. Mỗi lần thành công là một session tên `GitHubActions`, thời hạn 3.600 giây.

#### 5. Image sai kiến trúc CPU

Sau khi sửa trust policy, chạy lại `deploy-api`:

```text
# deploy-api run #2 (workflow_dispatch, main, commit 7fce6f7), job deploy: succeeded in 42s. Trích raw log, bỏ timestamp.
Runner Image: ubuntu-24.04 (Version 20261129.29.1), Region: centralus, Cloud: Azure
GITHUB_TOKEN Permissions: Contents: read, Metadata: read
Run aws-actions/configure-aws-credentials@v6
  role-to-assume: arn:aws:iam::111122223333:role/todo-github-deploy
  aws-region: ap-southeast-1
  audience: sts.amazonaws.com
Assuming role with OIDC
Authenticated as assumedRoleId AROAEXAMPLEROLEID:GitHubActions

Run aws sts get-caller-identity --query Arn --output text
env:
  AWS_ACCESS_KEY_ID: ***
  AWS_SECRET_ACCESS_KEY: ***
  AWS_SESSION_TOKEN: ***
arn:aws:sts::111122223333:assumed-role/todo-github-deploy/GitHubActions

Run TAG=${GITHUB_SHA::7} ...
Login Succeeded
#6 [1/6] FROM docker.io/library/python:3.14-slim@sha256:03d49e06...
#7 [2/6] RUN pip install --no-cache-dir boto3==1.44.23
#7 DONE 3.5s
...
#12 naming to 111122223333.dkr.ecr.ap-southeast-1.amazonaws.com/todo-api:7fce6f7 done
The push refers to repository [111122223333.dkr.ecr.ap-southeast-1.amazonaws.com/todo-api]
...
7fce6f7: digest: sha256:9bb570a83792271685b5c526f49f2f6b480c50e5fc5e67f8f6d50ab89589ec6d size: 2200

Run STATUS=$(aws ecs describe-services ...
##[notice]Service todo-api chưa có, chỉ đẩy image 7fce6f7
# Các step "Deploy và chờ service ổn định", "Smoke test": bỏ qua (0s)
```

Lần này OIDC thành công: `get-caller-identity` trả về session của role `todo-github-deploy`, các biến `AWS_ACCESS_KEY_ID`... bị GitHub che thành `***`. Image được đẩy lên ECR với tag `7fce6f7`. Service `todo-api` chưa tồn tại nên workflow dừng ở đó, đúng thiết kế.

Nhưng log cũng cho biết runner là `ubuntu-24.04` chạy trên Azure, tức máy **x86_64**, trong khi task definition từ Bài 38 khai báo `cpu_architecture = "ARM64"` (Fargate Graviton rẻ hơn khoảng 20%). Image build trên x86_64 chỉ có manifest cho `linux/amd64`; Fargate ARM64 chạy nó sẽ dừng ngay với lỗi `exec format error`. Có ba cách xử lý:

| Cách | Ưu, nhược |
|---|---|
| Build trên runner ARM (`runs-on: ubuntu-24.04-arm`) | Đơn giản, build nhanh như thường; cần runner ARM (GitHub cung cấp cho cả repo private) |
| `docker buildx` với QEMU, build `linux/arm64` (hoặc cả hai kiến trúc) trên runner x86 | Chạy được ở mọi runner; giả lập nên chậm hơn nhiều lần |
| Đổi task sang `X86_64` | Không phải sửa pipeline; mất phần tiết kiệm của Graviton |

Tôi chọn cách đầu: sửa `runs-on` và thêm một dòng in kiến trúc. Lần này commit thay đổi file workflow, khớp bộ lọc `paths`, nên chính lệnh `git push` kích hoạt workflow:

```text
# deploy-api run #3 (push lên main, commit 659d2ae "Build todo-api on an ARM runner..."): succeeded, 45s. Trích raw log.
Image: ubuntu-24.04-arm
Region: westus2
Authenticated as assumedRoleId AROAEXAMPLEROLEID:GitHubActions
Runner: aarch64
#6 [1/6] FROM docker.io/library/python:3.14-slim@sha256:03d49e06...
#6 DONE 5.1s
#7 DONE 2.7s
#12 naming to 111122223333.dkr.ecr.ap-southeast-1.amazonaws.com/todo-api:659d2ae done
659d2ae: digest: sha256:b12129075d709b3d1533c8e61b44e5a521d8d4614ca6cbb5f3d778814c4ccf8d size: 2200
##[notice]Service todo-api chưa có, chỉ đẩy image 659d2ae
```

Image `659d2ae` được build trên `aarch64`. Tiếp theo, tạo ECS service (stack `infra/ecs` của Bài 40, cùng VPC endpoint cho ECR, CloudWatch Logs và SSM ở stack `infra/network`) với `image_tag = "659d2ae"`: 27 tài nguyên, service ổn định sau 2 phút 9 giây. Đây là lần duy nhất tag image đi qua Terraform; từ đây pipeline thay image.

#### 6. Deploy thật: một lần báo lỗi sai, một lần thành công

Thay đổi code đầu tiên đi qua pipeline: thêm trường `arch` (kiến trúc CPU) vào `/api/info`. Push lên `main`, workflow chạy, và trong lúc đó một vòng lặp trên máy tôi gọi API qua ALB mỗi 3 giây:

```text
$ tóm tắt 120 lần gọi https://ecs.example.com/api/info, 00:24:44 tới 00:31:09
00:24:44 – 00:26:19   659d2ae (bản cũ)
00:26:22 – 00:27:49   xen kẽ 659d2ae và 9d2335c (cả hai đang chạy sau ALB)
00:27:52 – 00:31:09   9d2335c aarch64 (bản mới)
Lỗi: 0/120
```

Rolling update hoạt động đúng như Bài 40 mô tả: ECS chạy task mới trước, chờ ALB thấy chúng khoẻ, rồi mới dừng task cũ; có khoảng 1,5 phút hai phiên bản cùng phục vụ, và không request nào lỗi. Vậy mà job lại đỏ:

```text
# deploy-api run #4 (push, commit 9d2335c "Show CPU architecture in /api/info"): job failed in 4m 1s. Trích raw log (giờ UTC).
17:25:32 Task definition mới: arn:aws:ecs:ap-southeast-1:111122223333:task-definition/todo-api:8
17:25:32 Run aws ecs update-service --cluster "$CLUSTER" --service "$SERVICE" --task-definition "$TD" ...
17:25:34 ecs-svc/3863270004961008608	IN_PROGRESS
17:28:46 Đang chạy: arn:aws:ecs:ap-southeast-1:111122223333:task-definition/todo-api:8 (IN_PROGRESS)
17:28:46 ##[error]Deploy thất bại, service đã quay về bản trước
17:28:46 ##[error]Process completed with exit code 1.

# Ngay sau đó, từ máy tôi (giờ +07):
$ aws ecs describe-services --cluster todo --services todo-api --query 'services[0].deployments[].[status,taskDefinition,rolloutState,updatedAt]'
PRIMARY	todo-api:8	COMPLETED	2026-12-15T00:28:48.817000+07:00

$ aws ecs describe-services ... --query 'services[0].events[:8].[createdAt,message]'
00:28:48.877  (service todo-api) has reached a steady state.
00:28:48.876  (service todo-api) (deployment ecs-svc/3863270004961008608) deployment completed.
00:27:47.475  (service todo-api, taskSet ecs-svc/9274269585369167927) has begun draining connections on 1 tasks.
00:27:47.471  (service todo-api) deregistered 1 targets in (target-group ...)
00:27:36.596  (service todo-api) has stopped 1 running tasks: (task ...).
00:27:05.474  (service todo-api, taskSet ecs-svc/9274269585369167927) has begun draining connections on 1 tasks.
00:27:05.470  (service todo-api) deregistered 1 targets in (target-group ...)
00:26:56.155  (service todo-api) has stopped 1 running tasks: (task ...).
```

`aws ecs wait services-stable` trả về lúc 17:28:46 UTC (00:28:46 giờ Việt Nam) vì số task đang chạy đã bằng số mong muốn và chỉ còn một deployment. Nhưng ECS chỉ đổi `rolloutState` sang `COMPLETED` lúc 00:28:48.8, sau đó 2,8 giây. Bước kiểm tra của tôi đọc trạng thái giữa hai thời điểm đó, thấy `IN_PROGRESS` và kết luận sai là đã bị rollback. Deploy thật ra đã thành công.

Bài học: `services-stable` kiểm tra số lượng task, không phải kết quả của deployment. Cách đúng là theo dõi chính deployment vừa tạo cho tới khi `rolloutState` là `COMPLETED` hoặc `FAILED`, như bản workflow ở mục 3.1. Commit sửa workflow cũng nằm trong `paths` nên tự kích hoạt một lần deploy mới:

![Job deploy của run #5: bước Deploy và chờ rollout xong in IN_PROGRESS mỗi 16 giây từ 17:30:28 tới 17:33:41, rồi COMPLETED lúc 17:33:57; bước Smoke test in API trả về version 112791a](/assets/images/post_378/console-02-deploy-ok.jpg)

```text
# deploy-api run #5 (push, commit 112791a "Wait for the ECS deployment's rolloutState..."): Success, total 4m 22s. Trích raw log (giờ UTC).
17:29:48 Authenticated as assumedRoleId AROAEXAMPLEROLEID:GitHubActions
17:29:50 arn:aws:sts::111122223333:assumed-role/todo-github-deploy/GitHubActions
17:29:50 Runner: aarch64
17:30:04 #12 naming to 111122223333.dkr.ecr.ap-southeast-1.amazonaws.com/todo-api:112791a done
17:30:22 112791a: digest: sha256:197331add2f26cabdbd5b41710c1035deb370680a51eabdf05aeb700932f713c size: 2200
17:30:25 Task definition mới: arn:aws:ecs:ap-southeast-1:111122223333:task-definition/todo-api:9
17:30:27 Deployment ecs-svc/8780615307412165820
17:30:28 IN_PROGRESS
17:30:44 IN_PROGRESS
... (cứ 16 giây một dòng IN_PROGRESS)
17:33:41 IN_PROGRESS
17:33:57 COMPLETED
17:33:58 API trả về version 112791a
```

Từ lúc push tới lúc smoke test xanh mất khoảng 4 phút 20 giây: build và đẩy image khoảng 35 giây, rollout 3 phút 30 giây. Phần lớn thời gian rollout là ECS chờ task mới qua health check của ALB, rồi rút kết nối khỏi task cũ (`deregistration_delay = 30` giây).

#### 7. Trang tĩnh

Run thành công của `deploy-site` (sau khi sửa trust policy):

```text
# deploy-site run #2 (workflow_dispatch, main, commit 7fce6f7): succeeded. Trích raw log.
Run aws-actions/configure-aws-credentials@v6
  role-to-assume: arn:aws:iam::111122223333:role/todo-github-deploy
Assuming role with OIDC
Authenticated as assumedRoleId AROAEXAMPLEROLEID:GitHubActions

Run sed -i "s/__BUILD__/${GITHUB_SHA::7}/" site/index.html

Run aws s3 sync site/ "s3://$BUCKET/" --delete
upload: site/index.html to s3://todo-site-bcl0kp/index.html

Run ID=$(aws cloudfront create-invalidation --distribution-id "$DISTRIBUTION" ...
Invalidation IB3RG254FATEZJVURZXHDDZR4S xong
```

```text
$ curl -s https://<distribution>.cloudfront.net/api/info
{"version": "112791a", "host": "ip-10-0-10-99.ap-southeast-1.compute.internal", "arch": "aarch64", "storage": "dynamodb"}

$ curl -s https://<distribution>.cloudfront.net/ | grep "Bản build"
<tr><td>Bản build của trang</td><td>7fce6f7</td></tr>
```

Trang `index.html` mang mã commit `7fce6f7` mà workflow ghi vào lúc build. Đường dẫn `/api/info` trên cùng domain CloudFront đi tới ALB của ECS và trả về bản API mới nhất, `112791a`. Hai workflow độc lập: sửa trang không build lại API, và ngược lại.

#### 8. Bộ công cụ CI/CD của AWS cho đề thi

Đề SAA không hỏi GitHub Actions mà hỏi các dịch vụ "Code*" của AWS. Mỗi dịch vụ ứng với một phần của pipeline trong bài:

| Dịch vụ | Làm gì | Tương ứng trong bài |
|---|---|---|
| **CodePipeline** | Điều phối các stage: Source → Build → Test → Deploy, có bước duyệt tay (manual approval) | File workflow và các job |
| **CodeBuild** | Chạy lệnh build, test trong container do AWS quản lý theo file `buildspec.yml`; tính tiền theo phút build | Runner `ubuntu-24.04-arm` chạy `docker build` |
| **CodeDeploy** | Deploy lên EC2/on-premises, Lambda, ECS với các chiến lược in-place, blue/green, canary, linear; tự rollback theo alarm | `update-service` + circuit breaker |
| **CodeArtifact** | Kho package (npm, pip, Maven) riêng của tổ chức | PyPI khi `pip install boto3` |
| **CodeConnections** (trước là CodeStar Connections) | Kết nối CodePipeline với GitHub, GitLab, Bitbucket | Trigger `on: push` |

**CodeCommit** là dịch vụ Git repo của AWS. Năm 2024 AWS ngừng nhận khách hàng mới, rồi tới tháng 11/2025 mở lại hoàn toàn; trong đề thi, nó thường là stage Source của CodePipeline.

##### 8.1. Các chiến lược deploy

| Chiến lược | Cách làm | Ưu, nhược |
|---|---|---|
| All-at-once (in-place) | Thay mọi instance cùng lúc | Nhanh nhất; có downtime, lỗi là ảnh hưởng toàn bộ |
| Rolling | Thay từng đợt, giữ một phần cũ chạy (ECS rolling update ở Bài 40 và bài này) | Không downtime; trong lúc deploy có hai phiên bản cùng chạy, rollback chậm |
| Blue/green | Dựng môi trường mới (green) song song, chuyển traffic một lần qua ALB hoặc DNS | Rollback tức thì bằng cách chuyển lại; tốn gấp đôi tài nguyên trong lúc deploy |
| Canary | Chuyển một phần nhỏ traffic (ví dụ 10%) sang bản mới, chờ, rồi chuyển hết | Phát hiện lỗi sớm với ít người dùng |
| Linear | Chuyển dần đều, ví dụ 10% mỗi phút | Như canary nhưng nhiều bước |

ECS có sẵn các strategy blue/green (từ 07/2025), linear và canary (từ 10/2025) ngay trong service, không cần CodeDeploy; trước đó blue/green cho ECS phải đi qua CodeDeploy. Lambda dùng alias có trọng số (Bài 41) cho canary và linear, CodeDeploy điều khiển việc chuyển trọng số. Elastic Beanstalk có thêm "immutable" (dựng nhóm instance mới hoàn toàn rồi đổi).

##### 8.2. Pipeline tương đương bằng dịch vụ AWS

Pipeline trong bài, viết bằng dịch vụ AWS, sẽ có dạng: CodePipeline với stage Source lấy code từ GitHub qua CodeConnections; stage Build chạy CodeBuild với `buildspec.yml` (đăng nhập ECR, `docker build`, `docker push`, xuất file `imagedefinitions.json` chứa tên container và URI image); stage Deploy dùng action "Amazon ECS" đọc `imagedefinitions.json` để cập nhật service, hoặc action "CodeDeploy" cho blue/green. CodeBuild chạy bằng một IAM service role, cũng là credential tạm thời, không cần access key.

Chọn GitHub Actions hay CodePipeline thường phụ thuộc vào nơi code đang nằm và đội đã quen gì. Với đề thi, nhớ: "tự động hoá release, nhiều stage, có bước duyệt" là CodePipeline; "build và test" là CodeBuild; "deploy blue/green hay canary lên EC2, ECS, Lambda, tự rollback khi alarm" là CodeDeploy.

#### 9. Kiểm tra

**Mức 1, tự kiểm tra bằng script.** Script `check-49.sh` so trạng thái trên AWS với commit mới nhất của nhánh `main`:

```text
$ SITE=https://<distribution>.cloudfront.net API=https://ecs.example.com bash lab/cicd-49/check-49.sh
origin/main = 112791a
PASS  trust policy: aud=sts.amazonaws.com, sub chỉ nhánh main
PASS  ECS: todo-api:9 chạy image tag 112791a (COMPLETED)
PASS  API https://ecs.example.com: 112791a aarch64
PASS  CloudFront: trang build 7fce6f7, /api/info = 112791a
PASS  ECR: tag 7fce6f7,112791a,9d2335c,659d2ae
5 PASS, 0 FAIL
```

**Mức 2, tự làm lại.** Thêm một job `test` chạy trước job `deploy` (`needs: test`) để chạy unit test của API, và xem deploy bị chặn khi test đỏ. Thêm `environment: production` cho job deploy, bật "Required reviewers" trong cài đặt environment của repo, rồi đổi điều kiện `sub` trong trust policy thành `repo:<owner>@<owner-id>/aws-todo-lab@<repo-id>:environment:production`: role chỉ dùng được khi có người duyệt.

**Mức 3, trả lời không cần console.** Vì sao trust policy cho GitHub bắt buộc phải có điều kiện `sub`? Vì sao workflow tag image bằng mã commit mà không dùng `latest`? Nếu một deploy làm task mới không qua health check, chuyện gì xảy ra với service và với job?

#### 10. Dọn tài nguyên

Hạ tầng của bài bị xoá theo thứ tự ngược lúc tạo (mỗi stack đều xem plan trước khi apply):

```text
$ terraform -chdir=infra/cicd destroy
Apply complete! Resources: 0 added, 0 changed, 9 destroyed.
$ terraform -chdir=infra/ecs destroy
Apply complete! Resources: 0 added, 0 changed, 27 destroyed.
$ terraform -chdir=infra/ecr destroy
Apply complete! Resources: 0 added, 0 changed, 3 destroyed.
$ terraform -chdir=infra/config destroy
Apply complete! Resources: 0 added, 0 changed, 3 destroyed.
$ terraform -chdir=infra/network apply    # enable_ecs_endpoints = false
Apply complete! Resources: 0 added, 0 changed, 6 destroyed.
```

- Stack `cicd` gồm OIDC provider, role, bucket trang tĩnh (`force_destroy = true`) và distribution CloudFront. Terraform phải tắt distribution và chờ nó lan ra mọi edge location rồi mới xoá được, nên bước này lâu nhất.
- Repository ECR có `force_delete = true` nên xoá được cả 4 image.
- Repo `aws-todo-lab` trên GitHub được giữ ở chế độ private. Role đã bị xoá nên các workflow trong đó, nếu có ai chạy, sẽ dừng ở bước OIDC.
- Bucket state, bảng `todos` và mạng VPC vẫn giữ tới cuối batch.

#### Tóm tắt

- CI/CD tự động hoá chuỗi build, kiểm tra, deploy mỗi lần code vào nhánh chính. GitHub Actions mô tả pipeline bằng workflow YAML, chạy trên runner GitHub cấp.
- Workflow nhận quyền AWS qua **OIDC**: GitHub phát token có chữ ký, STS kiểm tra rồi trả credential tạm thời của một IAM role. Không có access key nào phải lưu hay xoay vòng.
- Trust policy phải kiểm tra `aud = sts.amazonaws.com` và `sub` (repo, nhánh hoặc environment). Thiếu `sub` thì mọi repo trên GitHub đều assume được role. Repo tạo sau 15/07/2026 có `sub` dạng `repo:<owner>@<owner-id>/<repo>@<repo-id>:...`; CloudTrail ghi lại claim thật khi cần gỡ lỗi.
- Role của pipeline chỉ có quyền thay code: đẩy image vào một repository ECR, đăng ký task definition, update một service, `iam:PassRole` có điều kiện, ghi một bucket, invalidate một distribution.
- Image tag bằng mã commit, repository `IMMUTABLE`. Build đúng kiến trúc CPU của nơi chạy (runner ARM cho Fargate ARM64).
- Sau deploy, chờ `rolloutState` của chính deployment đó thay vì `services-stable`, rồi smoke test. Rolling update của ECS giữ dịch vụ không gián đoạn, có một khoảng hai phiên bản cùng chạy.
- Trang tĩnh: `aws s3 sync --delete` rồi invalidate CloudFront cho các file không có hash trong tên.
- Trong AWS: CodePipeline điều phối, CodeBuild build và test, CodeDeploy deploy với in-place, blue/green, canary, linear.

#### Góc ôn thi SAA

| Đề nói | Nghĩ ngay tới |
|---|---|
| Tự động hoá release qua nhiều stage, có bước duyệt tay | CodePipeline (manual approval action) |
| Build, chạy test, đóng gói mà không quản lý server build | CodeBuild (`buildspec.yml`) |
| Deploy lên EC2, ECS, Lambda với blue/green hoặc canary, tự rollback | CodeDeploy (hoặc blue/green, canary có sẵn của ECS) |
| Chuyển traffic dần sang bản Lambda mới | Alias có trọng số + CodeDeploy (canary, linear) |
| Pipeline bên ngoài (GitHub, GitLab) cần quyền vào AWS, không muốn lưu access key | OIDC identity provider + IAM role (`AssumeRoleWithWebIdentity`) |
| Ứng dụng hay pipeline đang nhúng access key dài hạn | Thay bằng IAM role, credential tạm thời từ STS |
| Không downtime, rollback tức thì, chấp nhận tốn gấp đôi tài nguyên lúc deploy | Blue/green |
| Thử bản mới với một phần nhỏ người dùng trước | Canary |
| Kho package npm, pip, Maven riêng của tổ chức | CodeArtifact |

#### Câu hỏi ôn tập

**1.** Một đội lưu access key của IAM user có quyền `AdministratorAccess` trong GitHub Secrets để GitHub Actions deploy lên AWS. Kiểm toán bảo mật yêu cầu bỏ mọi credential dài hạn. Nên đổi thế nào?

<details markdown="1"><summary>Đáp án</summary>
Tạo IAM OIDC identity provider cho `token.actions.githubusercontent.com` (audience `sts.amazonaws.com`) và một IAM role có trust policy cho phép `sts:AssumeRoleWithWebIdentity` từ provider đó, với điều kiện `aud` và `sub` chỉ đúng repo, nhánh hoặc environment được phép deploy. Workflow cấp `permissions: id-token: write` và dùng action `aws-actions/configure-aws-credentials` với `role-to-assume`. Quyền của role thu hẹp về đúng những gì pipeline cần thay vì `AdministratorAccess`. Sau đó xoá access key và IAM user cũ.
</details>

**2.** Trust policy của role cho GitHub Actions chỉ có điều kiện `token.actions.githubusercontent.com:aud = sts.amazonaws.com`. Rủi ro là gì?

<details markdown="1"><summary>Đáp án</summary>
Mọi workflow trên GitHub, của bất kỳ tài khoản nào, đều xin được token từ cùng issuer với cùng audience, nên đều assume được role này và có toàn bộ quyền của nó trong tài khoản AWS. Phải thêm điều kiện trên claim `sub` (hoặc `repository_id`, `repository_owner_id`), dùng `StringEquals` cho đúng repo và nhánh hoặc environment; tránh `StringLike` với `*` bao cả pull request.
</details>

**3.** Một công ty muốn tự động hoá release cho ứng dụng trên EC2 sau ALB: code trên CodeCommit, build và chạy unit test, có bước trưởng nhóm duyệt trước khi lên production, và deploy kiểu blue/green để rollback nhanh. Chọn những dịch vụ nào?

<details markdown="1"><summary>Đáp án</summary>
CodePipeline điều phối các stage: Source (CodeCommit), Build (CodeBuild chạy `buildspec.yml`, build và unit test), một manual approval action, rồi Deploy bằng CodeDeploy với deployment group kiểu blue/green gắn Auto Scaling group và ALB. CodeDeploy dựng nhóm instance mới, chuyển traffic qua ALB, và có thể tự rollback khi CloudWatch alarm báo lỗi.
</details>

**4.** Đội muốn deploy phiên bản mới của một hàm Lambda cho 10% traffic trong 10 phút, nếu alarm lỗi không kêu thì chuyển hết. Làm thế nào?

<details markdown="1"><summary>Đáp án</summary>
Publish version mới, trỏ alias (ví dụ `live`) mà client gọi tới, dùng CodeDeploy với deployment configuration `LambdaCanary10Percent10Minutes`: alias chuyển 10% trọng số sang version mới, sau 10 phút chuyển 100%. Gắn CloudWatch alarm (Errors, Duration) vào deployment để CodeDeploy tự rollback alias về version cũ khi alarm vào trạng thái ALARM. AWS SAM khai báo việc này bằng `DeploymentPreference`.
</details>

**5.** Sau khi deploy lên ECS bằng pipeline, người dùng thấy trong vài phút có lúc nhận phản hồi của bản cũ, có lúc của bản mới. Vì sao, có phải lỗi không, và nếu không chấp nhận được thì đổi gì?

<details markdown="1"><summary>Đáp án</summary>
Đó là hành vi bình thường của rolling update: ECS chạy task mới song song task cũ (trong giới hạn `maximumPercent`), ALB gửi request tới cả hai cho tới khi task cũ bị dừng. Nếu ứng dụng không chịu được hai phiên bản cùng chạy (ví dụ thay đổi schema không tương thích), dùng blue/green: bản mới chạy trên target group riêng, traffic chuyển một lần, rollback bằng cách chuyển lại. Thay đổi schema cũng nên chia thành nhiều bước tương thích ngược (expand và contract).
</details>

Bài 50 khép lại phần quản trị: AWS Organizations, SCP, Control Tower để quản lý nhiều tài khoản, cùng Cost Explorer, Compute Optimizer và Trusted Advisor để theo dõi chi phí và tối ưu.
