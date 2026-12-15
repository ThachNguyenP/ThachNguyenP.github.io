---
layout: post
title:  "377. AWS cho backend developer (Bài 48: Infrastructure as Code chuyên sâu: Terraform remote state trên S3, module, và CloudFormation cho đề thi)."
date:   2026-11-30 15:50:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, Terraform, CloudFormation, IaC, S3]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 48
---
Từ Bài 2, mọi tài nguyên của series đều được tạo bằng Terraform, và file **state** của mỗi stack (`terraform.tfstate`) nằm ngay trên máy tôi. Cách này đủ cho một người làm lab, nhưng không dùng được khi làm việc thật: một đồng nghiệp chạy `terraform apply` từ máy khác sẽ không thấy state của tôi và tạo trùng tài nguyên; hai người cùng apply một lúc có thể ghi đè state của nhau; mất máy là mất state. Bài 49 còn cần GitHub Actions chạy Terraform, nên state bắt buộc phải nằm ở một nơi chung.

Bài này giải quyết ba việc: đưa state lên S3 có khoá chống ghi đồng thời; tách đoạn code lặp lại thành **module**; và làm quen với **AWS CloudFormation**, công cụ IaC của chính AWS mà đề SAA hay hỏi (change set, drift, rollback, DeletionPolicy, StackSets).

> **Trong bài này**
> - **Bạn sẽ làm được:** tạo bucket S3 an toàn cho state; chuyển state của một stack từ máy lên S3 bằng `terraform init -migrate-state`; thấy cơ chế khoá state hoạt động; viết module có validation và dùng nó nhiều lần; đổi cấu trúc code bằng khối `moved` mà không tạo lại tài nguyên; viết template CloudFormation, đọc change set, phát hiện và sửa drift, xem stack rollback khi update lỗi, giữ tài nguyên bằng `DeletionPolicy: Retain`.
> - **Thời gian:** khoảng 1,5 giờ.
> - **Chi phí:** gần như 0: vài KB trên S3, vài hàng đợi SQS không có message; CloudFormation không tính phí cho tài nguyên của AWS.
> - **Cần có:** stack `infra/dynamodb` (bảng `todos`) đang chạy.
> - **Đề thi SAA-C03:** đề hay hỏi: CloudFormation template gồm những phần nào, change set để xem trước thay đổi, drift detection, rollback khi tạo hay update lỗi, `DeletionPolicy` (Retain, Snapshot), StackSets để triển khai nhiều tài khoản và Region, cross-stack reference bằng Export/ImportValue.

> **Thuật ngữ trong bài**
> - **State**: file JSON Terraform dùng để nhớ tài nguyên nào trong code ứng với tài nguyên thật nào trên AWS (ID, ARN, thuộc tính).
> - **Backend**: nơi Terraform lưu state: `local` (file trên máy, mặc định), `s3`, Terraform Cloud...
> - **State lock**: khoá ngăn hai lệnh Terraform cùng ghi một state.
> - **Module**: một thư mục code Terraform nhận biến đầu vào, trả output, được gọi lại nhiều lần như một hàm.
> - **Stack** (CloudFormation): tập tài nguyên được tạo, cập nhật và xoá cùng nhau từ một template.
> - **Drift**: tài nguyên thật khác với những gì IaC khai báo, thường do ai đó sửa tay trên console.

#### 1. State và vì sao không để ở máy

Khi chạy `terraform plan`, Terraform đọc state để biết tài nguyên nào đã có, gọi API của AWS để lấy trạng thái thật, rồi so với code. Không có state, Terraform coi như chưa có gì và sẽ tạo mới toàn bộ. State còn chứa thuộc tính của tài nguyên, có khi gồm cả dữ liệu nhạy cảm (mật khẩu database sinh ra, private key), nên phải được bảo vệ như một secret.

| | Backend `local` | Backend `s3` |
|---|---|---|
| Nơi lưu | File `terraform.tfstate` trên máy chạy lệnh | Object trong bucket S3 |
| Làm việc nhóm, CI/CD | Không: mỗi máy một state | Có: mọi người và pipeline dùng chung |
| Chống ghi đồng thời | Khoá file trên một máy | File `.tflock` trên S3 (Terraform 1.10 trở lên) |
| Lịch sử, khôi phục | Chỉ `terraform.tfstate.backup` (một bản) | S3 versioning giữ mọi phiên bản |
| Mã hoá, phân quyền | Theo quyền file trên máy | SSE, bucket policy, IAM |

Trước Terraform 1.10, backend S3 cần thêm một bảng DynamoDB để khoá state. Từ 1.10, `use_lockfile = true` dùng tính năng ghi có điều kiện của S3 (`If-None-Match`), không cần bảng DynamoDB nữa; cách cũ đã bị đánh dấu deprecated.

#### 2. Bucket chứa state

Bucket chứa state không thể tự nằm trong state trên chính nó (phải có bucket trước thì mới lưu state vào được), nên stack `infra/state` là stack duy nhất cố tình giữ state ở máy. Trong công ty, stack "bootstrap" như vậy thường chạy một lần bởi người quản trị, hoặc tạo bằng CloudFormation.

```hcl
resource "aws_s3_bucket" "state" {
  bucket = "todo-tfstate-${random_string.suffix.result}"

  # Chặn terraform destroy xoá nhầm bucket chứa state; muốn xoá phải sửa dòng này trước
  lifecycle {
    prevent_destroy = true
  }
}

# Giữ mọi phiên bản của file state: ghi hỏng thì lấy lại bản trước
resource "aws_s3_bucket_versioning" "state" {
  bucket = aws_s3_bucket.state.id
  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "state" {
  bucket = aws_s3_bucket.state.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

resource "aws_s3_bucket_public_access_block" "state" {
  bucket                  = aws_s3_bucket.state.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

# State có thể chứa dữ liệu nhạy cảm: chỉ cho truy cập qua HTTPS
data "aws_iam_policy_document" "state" {
  statement {
    sid       = "DenyInsecureTransport"
    effect    = "Deny"
    actions   = ["s3:*"]
    resources = [aws_s3_bucket.state.arn, "${aws_s3_bucket.state.arn}/*"]
    principals {
      type        = "*"
      identifiers = ["*"]
    }
    condition {
      test     = "Bool"
      variable = "aws:SecureTransport"
      values   = ["false"]
    }
  }
}

resource "aws_s3_bucket_policy" "state" {
  bucket = aws_s3_bucket.state.id
  policy = data.aws_iam_policy_document.state.json
}

# Phiên bản cũ của state chỉ giữ 90 ngày
resource "aws_s3_bucket_lifecycle_configuration" "state" {
  bucket = aws_s3_bucket.state.id
  rule {
    id     = "expire-old-state-versions"
    status = "Enabled"
    filter {}
    noncurrent_version_expiration {
      noncurrent_days = 90
    }
  }
  depends_on = [aws_s3_bucket_versioning.state]
}
```

| Thiết lập | Vì sao |
|---|---|
| `prevent_destroy = true` | `terraform destroy` từ chối xoá bucket; muốn xoá phải sửa code trước, tránh mất state của mọi stack chỉ vì một lệnh nhầm |
| Versioning | Mỗi lần ghi state là một phiên bản mới; state bị ghi hỏng thì lấy lại bản trước |
| Mã hoá SSE-S3, Block Public Access | State có dữ liệu nhạy cảm, không bao giờ được public |
| Policy `DenyInsecureTransport` | Từ chối mọi request không qua HTTPS (`aws:SecureTransport = false`), kể cả từ người có quyền |
| Lifecycle | Phiên bản cũ của state chỉ giữ 90 ngày |

Apply tạo 7 tài nguyên, bucket có tên `todo-tfstate-x6fsjy` (6 ký tự ngẫu nhiên vì tên bucket là duy nhất toàn cầu).

#### 3. Chuyển state của stack `dynamodb` lên S3

##### 3.1. Khai báo backend và migrate

Thêm file `infra/dynamodb/backend.tf`:

```hcl
# Bài 48: state của stack này nằm trên S3, không còn ở máy
terraform {
  backend "s3" {
    bucket       = "todo-tfstate-x6fsjy"
    key          = "dynamodb/terraform.tfstate"
    region       = "ap-southeast-1"
    profile      = "admin"
    encrypt      = true
    use_lockfile = true # khoá bằng file .tflock trên S3, không cần bảng DynamoDB
  }
}
```

Khối `backend` không dùng được biến (`var.region`), vì Terraform đọc nó trước khi xử lý biến. Muốn tái sử dụng cho nhiều môi trường, để trống một phần rồi truyền lúc init: `terraform init -backend-config="bucket=..."` (partial configuration). Mỗi stack dùng một `key` khác nhau trong cùng bucket.

```text
$ terraform -chdir=infra/dynamodb init -migrate-state
Initializing the backend...
Do you want to copy existing state to the new backend?
  Pre-existing state was found while migrating the previous "local" backend to the
  newly configured "s3" backend. No existing state was found in the newly
  configured "s3" backend. Do you want to copy this state to the new "s3"
  backend? Enter "yes" to copy and "no" to start with an empty state.

  Enter a value: yes

Successfully configured the backend "s3"! Terraform will automatically
use this backend unless the backend configuration changes.

Initializing provider plugins...
- Reusing version 6.75.0 of hashicorp/aws from the dependency lock file
- Using previously-installed hashicorp/aws v6.75.0

Terraform has been successfully initialized!

You may now begin working with Terraform. Try running "terraform plan" to see
any changes that are required for your infrastructure. All Terraform commands
should now work.

If you ever set or change modules or backend configuration for Terraform,
rerun this command to reinitialize your working directory. If you forget, other
commands will detect it and remind you to do so if necessary.
```

Terraform hỏi có chép state từ backend cũ (`local`) sang backend mới (`s3`) không; trả lời `yes`. Sau đó:

```text
$ terraform -chdir=infra/dynamodb plan
No changes. Your infrastructure matches the configuration.
$ aws s3api list-object-versions --bucket todo-tfstate-x6fsjy --query "Versions[].[Key, VersionId, Size, IsLatest]" --output text
dynamodb/terraform.tfstate	h8yYUUkeULSWsyFZxgckhEbPTAXbUWi.	4136	True
dynamodb/terraform.tfstate.tflock	YN.Vg2u8FKCB1t2uX3Hxi7PvawIanTcW	238	False
dynamodb/terraform.tfstate.tflock	0FaNevXsd0jZh5zctY6snW4UUUJFSB9T	248	False
```

- `plan` báo không có thay đổi: Terraform đọc state từ S3 và thấy bảng `todos` vẫn khớp với code. File `terraform.tfstate` trên máy còn lại 0 byte.
- Trên S3 có object `dynamodb/terraform.tfstate` (4.136 byte). Hai phiên bản của `terraform.tfstate.tflock` là file khoá được tạo khi `init` và `plan` chạy, rồi bị xoá khi lệnh kết thúc; vì bucket bật versioning nên phiên bản cũ của chúng vẫn còn (`IsLatest = False`), và sẽ hết hạn theo lifecycle.

##### 3.2. Khoá state

Chạy một `terraform plan` ở nền, và 1,5 giây sau chạy `plan` thứ hai với `-lock-timeout=0s` (không chờ):

```text
$ terraform -chdir=infra/dynamodb plan    # chạy trong lúc một terraform plan khác đang chạy

Error: Error acquiring the state lock

Error message: operation error S3: PutObject, https response error
StatusCode: 412, RequestID: 5XDCYA0BKX4H22BX, HostID:
ujtpAoBSuJMOJbErCJts/tIrjEQgo8rjLONoNyEK1L3rlerkuLKu4T8AFEHGNvy5ukoLDOd5HFrx1J+V4J2IPwUU9KiVlvdy,
api error PreconditionFailed: At least one of the pre-conditions you
specified did not hold
Lock Info:
  ID:        73f48a9a-c6f8-eb2b-02e6-83d6e68979bc
  Path:      todo-tfstate-x6fsjy/dynamodb/terraform.tfstate
  Operation: OperationTypePlan
  Who:       <user>@<host>
  Version:   1.17.3
  Created:   2026-12-14 16:40:00.223348 +0000 UTC
  Info:      


Terraform acquires a state lock to protect the state from being written
by multiple users at the same time. Please resolve the issue above and try
again. For most commands, you can disable locking with the "-lock=false"
flag, but this is not recommended.
```

Lệnh thứ hai cố tạo file `.tflock` bằng `PutObject` có điều kiện "chỉ ghi nếu object chưa tồn tại"; S3 trả `412 PreconditionFailed` vì file khoá của lệnh thứ nhất đang có. `Lock Info` cho biết ai đang giữ khoá, đang chạy lệnh gì và từ lúc nào. Lệnh thứ nhất vẫn chạy bình thường. Mặc định Terraform chờ khoá trong 0 giây; trong CI nên đặt `-lock-timeout=5m` để các job nối đuôi nhau thay vì thất bại. Nếu một lệnh bị kill giữa chừng và để lại khoá, gỡ bằng `terraform force-unlock <ID>`, sau khi chắc chắn không còn ai đang chạy.

#### 4. Module

##### 4.1. Phiên bản 1: viết thẳng trong stack

Stack mới `infra/iac` (state ở `iac/terraform.tfstate` trên cùng bucket) tạo hàng đợi `todo-import` cho việc nhập todo từ file CSV, kèm DLQ như Bài 44, và một IAM policy cho worker. ARN của bảng `todos` được đọc từ state của stack `dynamodb` trên S3:

```hcl
data "terraform_remote_state" "dynamodb" {
  backend = "s3"
  config = {
    bucket  = "todo-tfstate-x6fsjy"
    key     = "dynamodb/terraform.tfstate"
    region  = "ap-southeast-1"
    profile = "admin"
  }
}

resource "aws_sqs_queue" "import_dlq" {
  name                      = "todo-import-dlq"
  message_retention_seconds = 1209600 # 14 ngày
}
resource "aws_sqs_queue" "import" {
  name                       = "todo-import"
  visibility_timeout_seconds = 60
  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.import_dlq.arn
    maxReceiveCount     = 3
  })
}
```

`terraform_remote_state` tiện nhưng tạo liên kết chặt: stack `iac` cần quyền đọc toàn bộ state của stack `dynamodb`, kể cả những thuộc tính nhạy cảm. Cách lỏng hơn là stack nguồn ghi giá trị cần chia sẻ vào Parameter Store (như Bài 36 làm với Cognito), stack khác đọc bằng data source `aws_ssm_parameter`.

##### 4.2. Tách thành module

Bộ ba "hàng đợi + DLQ + redrive allow policy" sẽ lặp lại cho mọi hàng đợi. Module `infra/modules/queue` gom chúng lại:

```hcl
# infra/modules/queue/variables.tf
variable "name" {
  description = "Tên hàng đợi chính; DLQ có tên <name>-dlq"
  type        = string
}

variable "visibility_timeout" {
  description = "Giây; nên lớn hơn thời gian xử lý một message"
  type        = number
  default     = 60
}

variable "max_receive_count" {
  description = "Số lần nhận tối đa trước khi message bị chuyển sang DLQ"
  type        = number
  default     = 3

  validation {
    condition     = var.max_receive_count >= 1 && var.max_receive_count <= 1000
    error_message = "max_receive_count phải từ 1 tới 1000."
  }
}

variable "dlq_retention_days" {
  type    = number
  default = 14
}
```

```hcl
# infra/modules/queue/main.tf
# Module: một hàng đợi SQS kèm dead-letter queue (Bài 44), dùng lại cho nhiều việc
resource "aws_sqs_queue" "dlq" {
  name                      = "${var.name}-dlq"
  message_retention_seconds = var.dlq_retention_days * 86400
}

resource "aws_sqs_queue" "main" {
  name                       = var.name
  visibility_timeout_seconds = var.visibility_timeout
  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.dlq.arn
    maxReceiveCount     = var.max_receive_count
  })
}

# Chỉ hàng đợi chính được dùng DLQ này
resource "aws_sqs_queue_redrive_allow_policy" "dlq" {
  queue_url = aws_sqs_queue.dlq.id
  redrive_allow_policy = jsonencode({
    redrivePermission = "byQueue"
    sourceQueueArns   = [aws_sqs_queue.main.arn]
  })
}
```

Stack `iac` gọi module và dùng output của nó:

```hcl
module "import_queue" {
  source = "../modules/queue"
  name   = "todo-import"
}

# Báo Terraform: tài nguyên cũ nay nằm trong module, chỉ đổi địa chỉ chứ không tạo lại
moved {
  from = aws_sqs_queue.import
  to   = module.import_queue.aws_sqs_queue.main
}
# ... tương tự cho DLQ và redrive allow policy

# trong policy của worker
    resources = [module.import_queue.arn]
```

Trong state, mỗi tài nguyên có một địa chỉ. Khi chuyển vào module, địa chỉ đổi từ `aws_sqs_queue.import` sang `module.import_queue.aws_sqs_queue.main`. Nếu không nói gì, Terraform hiểu là xoá cái cũ, tạo cái mới:

```text
$ terraform -chdir=infra/iac plan    # cùng code đó nhưng bỏ ba khối moved
  # data.aws_iam_policy_document.import_worker will be read during apply
  # (config refers to values not yet known)
  # aws_iam_policy.import_worker will be updated in-place
  # aws_sqs_queue.import will be destroyed
  # (because aws_sqs_queue.import is not in configuration)
  # aws_sqs_queue.import_dlq will be destroyed
  # (because aws_sqs_queue.import_dlq is not in configuration)
  # aws_sqs_queue_redrive_allow_policy.import_dlq will be destroyed
  # (because aws_sqs_queue_redrive_allow_policy.import_dlq is not in configuration)
  # module.import_queue.aws_sqs_queue.dlq will be created
  # module.import_queue.aws_sqs_queue.main will be created
  # module.import_queue.aws_sqs_queue_redrive_allow_policy.dlq will be created
Plan: 3 to add, 1 to change, 3 to destroy.
```

Với hàng đợi, xoá rồi tạo lại nghĩa là mất mọi message đang chờ (và SQS bắt chờ 60 giây mới tạo lại được hàng đợi cùng tên). Với database thì là mất dữ liệu. Khối `moved` cho Terraform biết đó là cùng một tài nguyên:

```text
$ terraform -chdir=infra/iac plan

Terraform will perform the following actions:

  # aws_sqs_queue.import_dlq has moved to module.import_queue.aws_sqs_queue.dlq
    resource "aws_sqs_queue" "dlq" {
        id                                = "https://sqs.ap-southeast-1.amazonaws.com/111122223333/todo-import-dlq"
        name                              = "todo-import-dlq"
        tags                              = {}
        # (20 unchanged attributes hidden)
    }

  # aws_sqs_queue.import has moved to module.import_queue.aws_sqs_queue.main
    resource "aws_sqs_queue" "main" {
        id                                = "https://sqs.ap-southeast-1.amazonaws.com/111122223333/todo-import"
        name                              = "todo-import"
        tags                              = {}
        # (20 unchanged attributes hidden)
    }

  # aws_sqs_queue_redrive_allow_policy.import_dlq has moved to module.import_queue.aws_sqs_queue_redrive_allow_policy.dlq
    resource "aws_sqs_queue_redrive_allow_policy" "dlq" {
        id                   = "https://sqs.ap-southeast-1.amazonaws.com/111122223333/todo-import-dlq"
        # (3 unchanged attributes hidden)
    }

Plan: 0 to add, 0 to change, 0 to destroy.



```

`0 to add, 0 to change, 0 to destroy`: chỉ state được cập nhật địa chỉ. Trước Terraform 1.1 phải làm việc này bằng tay với `terraform state mv`; khối `moved` tốt hơn vì nằm trong code, được review, và mọi người chạy code đó đều được chuyển như nhau.

##### 4.3. Dùng module lần thứ hai, và validation

Hàng đợi `todo-export` xử lý lâu hơn nên cần visibility timeout 300 giây. Lần đầu tôi gõ nhầm `max_receive_count = 5000`:

```text
$ terraform -chdir=infra/iac plan    # module export_queue với max_receive_count = 5000
Error: Invalid value for variable
  on main.tf line 24, in module "export_queue":
  24:   max_receive_count  = 5000
    ├────────────────
    │ var.max_receive_count is 5000
max_receive_count phải từ 1 tới 1000.
This was checked by the validation rule at
../modules/queue/variables.tf:17,3-13.
```

Khối `validation` trong module bắt lỗi ngay khi plan, trước khi gọi AWS. Sửa thành 5:

```text
$ terraform -chdir=infra/iac plan    # sửa thành max_receive_count = 5
  # module.export_queue.aws_sqs_queue.dlq will be created
  # module.export_queue.aws_sqs_queue.main will be created
  # module.export_queue.aws_sqs_queue_redrive_allow_policy.dlq will be created
Plan: 3 to add, 0 to change, 0 to destroy.
export_queue_url = "https://sqs.ap-southeast-1.amazonaws.com/111122223333/todo-export"
import_queue_url = "https://sqs.ap-southeast-1.amazonaws.com/111122223333/todo-import"
```

```text
$ terraform -chdir=infra/iac state list
data.aws_iam_policy_document.import_worker
data.terraform_remote_state.dynamodb
aws_iam_policy.import_worker
module.export_queue.aws_sqs_queue.dlq
module.export_queue.aws_sqs_queue.main
module.export_queue.aws_sqs_queue_redrive_allow_policy.dlq
module.import_queue.aws_sqs_queue.dlq
module.import_queue.aws_sqs_queue.main
module.import_queue.aws_sqs_queue_redrive_allow_policy.dlq
$ aws s3api list-object-versions --bucket todo-tfstate-x6fsjy --prefix iac/ --query "Versions[?ends_with(Key, '.tfstate')].[LastModified, Size, IsLatest]" --output text
2026-12-14T16:44:41+00:00	16759	True
2026-12-14T16:44:41+00:00	16209	False
2026-12-14T16:44:15+00:00	14957	False
2026-12-14T16:43:06+00:00	11359	False
2026-12-14T16:42:10+00:00	10801	False
2026-12-14T16:41:44+00:00	5331	False
```

Mỗi lần apply, state trên S3 có thêm một phiên bản. Module có thể đặt ở thư mục cùng repo (`source = "../modules/queue"`), trong một Git repo riêng có gắn tag phiên bản (`source = "git::https://...?ref=v1.2.0"`), hoặc trên Terraform Registry (`source = "terraform-aws-modules/sqs/aws"`, kèm `version`). Module dùng chung cho nhiều đội nên gắn phiên bản, để thay đổi trong module không âm thầm ảnh hưởng mọi nơi dùng nó.

#### 5. CloudFormation

##### 5.1. Template

CloudFormation là dịch vụ IaC của AWS: ta gửi một **template** (YAML hoặc JSON), AWS tạo **stack** và tự giữ trạng thái, không có file state nào phải lo. Template tạo cùng hàng đợi kèm DLQ:

```yaml
AWSTemplateFormatVersion: "2010-09-09"
Description: "Bài 48: hàng đợi SQS kèm dead-letter queue, viết bằng CloudFormation"

Parameters:
  QueueName:
    Type: String
    Default: todo-cfn-notify
    Description: Tên hàng đợi chính; DLQ có tên <QueueName>-dlq
  MaxReceiveCount:
    Type: Number
    Default: 3
    Description: Số lần nhận tối đa trước khi message sang DLQ

Resources:
  DeadLetterQueue:
    Type: AWS::SQS::Queue
    DeletionPolicy: Retain        # xoá stack vẫn giữ DLQ (có thể còn message cần xem)
    UpdateReplacePolicy: Retain
    Properties:
      QueueName: !Sub "${QueueName}-dlq"
      MessageRetentionPeriod: 1209600

  MainQueue:
    Type: AWS::SQS::Queue
    Properties:
      QueueName: !Ref QueueName
      VisibilityTimeout: 60
      RedrivePolicy:
        deadLetterTargetArn: !GetAtt DeadLetterQueue.Arn
        maxReceiveCount: !Ref MaxReceiveCount

Outputs:
  QueueUrl:
    Value: !Ref MainQueue        # với AWS::SQS::Queue, Ref trả về URL
  QueueArn:
    Value: !GetAtt MainQueue.Arn
    Export:
      Name: !Sub "${AWS::StackName}-QueueArn"   # stack khác dùng bằng !ImportValue
```

| Phần | Nghĩa là gì |
|---|---|
| `Parameters` | Giá trị truyền vào khi tạo hay update stack, có thể có `AllowedValues`, `MinValue`, `MaxValue` |
| `Mappings`, `Conditions` | Bảng tra theo khoá (ví dụ AMI theo Region), điều kiện tạo tài nguyên |
| `Resources` | Phần bắt buộc duy nhất: các tài nguyên cần tạo |
| `Outputs` | Giá trị trả ra; `Export` cho stack khác dùng bằng `!ImportValue` (cross-stack reference) |
| `!Ref`, `!GetAtt`, `!Sub` | Hàm nội tại: tham chiếu parameter hay tài nguyên, lấy thuộc tính, ghép chuỗi |
| `DeletionPolicy` | Khi xoá stack: `Delete` (mặc định), `Retain` (giữ lại), `Snapshot` (chụp snapshot với RDS, EBS, ElastiCache... rồi xoá) |

##### 5.2. Tạo stack

```text
$ aws cloudformation validate-template --template-body file://cfn/queue.yaml --query "Parameters[].[ParameterKey, DefaultValue]" --output text
MaxReceiveCount	3
QueueName	todo-cfn-notify
$ aws cloudformation deploy --stack-name todo-cfn --template-file cfn/queue.yaml --tags Project=aws-lab

Waiting for changeset to be created..
Waiting for stack create/update to complete
Successfully created/updated stack - todo-cfn
$ aws cloudformation describe-stack-events --stack-name todo-cfn --query "reverse(StackEvents)[].[Timestamp, LogicalResourceId, ResourceStatus]" --output text
2026-12-14T16:45:04.471000+00:00	todo-cfn	REVIEW_IN_PROGRESS
2026-12-14T16:45:09.953000+00:00	todo-cfn	CREATE_IN_PROGRESS
2026-12-14T16:45:11.628000+00:00	DeadLetterQueue	CREATE_IN_PROGRESS
2026-12-14T16:45:12.477000+00:00	DeadLetterQueue	CREATE_IN_PROGRESS
2026-12-14T16:45:12.941000+00:00	DeadLetterQueue	CREATE_IN_PROGRESS
2026-12-14T16:45:13.391000+00:00	MainQueue	CREATE_IN_PROGRESS
2026-12-14T16:45:14.135000+00:00	MainQueue	CREATE_IN_PROGRESS
2026-12-14T16:45:14.542000+00:00	MainQueue	CREATE_IN_PROGRESS
2026-12-14T16:45:14.574000+00:00	todo-cfn	CREATE_IN_PROGRESS
2026-12-14T16:46:14.163000+00:00	DeadLetterQueue	CREATE_COMPLETE
2026-12-14T16:46:15.797000+00:00	MainQueue	CREATE_COMPLETE
2026-12-14T16:46:16.732000+00:00	todo-cfn	CREATE_COMPLETE
$ aws cloudformation describe-stacks --stack-name todo-cfn --query "Stacks[0].Outputs[].[OutputKey, OutputValue, ExportName]" --output text
QueueArn	arn:aws:sqs:ap-southeast-1:111122223333:todo-cfn-notify	todo-cfn-QueueArn
QueueUrl	https://sqs.ap-southeast-1.amazonaws.com/111122223333/todo-cfn-notify	None
```

`aws cloudformation deploy` tạo một change set rồi thực hiện nó. Events cho thấy CloudFormation tạo `DeadLetterQueue` trước vì `MainQueue` cần ARN của nó (`!GetAtt`). Mỗi hàng đợi mất khoảng một phút mới `CREATE_COMPLETE`: CloudFormation chờ hàng đợi mới tạo sẵn sàng trên toàn hệ thống SQS, trong khi Terraform trả về sau vài giây.

##### 5.3. Change set: xem trước thay đổi

Trước khi đổi tên hàng đợi, xem CloudFormation định làm gì:

```text
$ aws cloudformation create-change-set --stack-name todo-cfn --change-set-name rename --use-previous-template --parameters ParameterKey=QueueName,ParameterValue=todo-cfn-alerts ParameterKey=MaxReceiveCount,UsePreviousValue=true --query Id --output text
arn:aws:cloudformation:ap-southeast-1:111122223333:changeSet/rename/043cbc3f-8a3b-49ef-a67d-c23f22367678
$ aws cloudformation describe-change-set --stack-name todo-cfn --change-set-name rename --query "Changes[].ResourceChange.[LogicalResourceId, Action, Replacement, join(\`,\`, Scope)]" --output text
DeadLetterQueue	Modify	True	Properties
MainQueue	Modify	True	Properties
$ aws cloudformation delete-change-set --stack-name todo-cfn --change-set-name rename    # không thực hiện
(đã xoá change set, stack không đổi)
```

`Replacement = True` cho cả hai hàng đợi: tên hàng đợi SQS không đổi được, nên CloudFormation sẽ tạo hàng đợi mới và xoá hàng đợi cũ, mất mọi message. Change set tương đương `terraform plan`; trong môi trường production nên luôn tạo change set và đọc nó trước khi thực hiện. Tôi xoá change set này mà không thực hiện.

##### 5.4. Drift

Ai đó sửa visibility timeout trực tiếp, ngoài CloudFormation:

```text
$ aws sqs set-queue-attributes --queue-url $QUEUE_URL --attributes VisibilityTimeout=120    # sửa tay, ngoài CloudFormation
(thành công)
$ aws cloudformation detect-stack-drift --stack-name todo-cfn --query StackDriftDetectionId --output text
0e7dc580-f7de-11f1-a7a9-06ffe4dd0255
$ aws cloudformation describe-stack-drift-detection-status --stack-drift-detection-id $ID --query "[StackDriftStatus, DriftedStackResourceCount]" --output text
DRIFTED	1
$ aws cloudformation describe-stack-resource-drifts --stack-name todo-cfn --query "StackResourceDrifts[].[LogicalResourceId, StackResourceDriftStatus, PropertyDifferences[0].PropertyPath, PropertyDifferences[0].ExpectedValue, PropertyDifferences[0].ActualValue]" --output text
DeadLetterQueue	IN_SYNC	None	None	None
MainQueue	MODIFIED	/VisibilityTimeout	60	120
$ aws cloudformation deploy --stack-name todo-cfn --template-file cfn/queue.yaml --tags Project=aws-lab    # deploy lại đúng template cũ

Waiting for changeset to be created..

No changes to deploy. Stack todo-cfn is up to date
```

Drift detection so cấu hình thật của từng tài nguyên với template và báo `MainQueue` bị `MODIFIED`: mong đợi 60, thực tế 120. Đáng chú ý là `deploy` lại đúng template cũ trả lời "No changes to deploy": CloudFormation bình thường chỉ so template mới với template cũ, không so với tài nguyên thật, nên không tự sửa drift.

![Trang Drift details của stack todo-cfn: MainQueue có trạng thái MODIFIED, thuộc tính VisibilityTimeout mong đợi 60 nhưng giá trị hiện tại là 120](/assets/images/post_377/console-01-drift.jpg)

Console gợi ý tạo **drift-aware change set**, loại change set so cả ba thứ: template, lần deploy trước và trạng thái thật:

```text
$ aws cloudformation create-change-set --stack-name todo-cfn --change-set-name revert-drift --use-previous-template --parameters ParameterKey=QueueName,UsePreviousValue=true ParameterKey=MaxReceiveCount,UsePreviousValue=true --deployment-mode REVERT_DRIFT --query Id --output text
arn:aws:cloudformation:ap-southeast-1:111122223333:changeSet/revert-drift/89812e2b-0318-4e96-8daf-4cc0309beea2
$ aws cloudformation describe-change-set --stack-name todo-cfn --change-set-name revert-drift --query "Changes[].ResourceChange.{Resource: LogicalResourceId, Action: Action, Replacement: Replacement, Drift: ResourceDriftStatus, Change: Details[0].Target.{Property: Name, Before: BeforeValue, BeforeFrom: BeforeValueFrom, After: AfterValue, AfterFrom: AfterValueFrom}}"
[
    {
        "Resource": "MainQueue",
        "Action": "Modify",
        "Replacement": "False",
        "Drift": "MODIFIED",
        "Change": {
            "Property": "VisibilityTimeout",
            "Before": "120",
            "BeforeFrom": "ACTUAL_STATE",
            "After": "60",
            "AfterFrom": "TEMPLATE"
        }
    }
]
$ aws cloudformation execute-change-set --stack-name todo-cfn --change-set-name revert-drift && aws cloudformation wait stack-update-complete --stack-name todo-cfn
(UPDATE_COMPLETE)
$ aws sqs get-queue-attributes --queue-url $QUEUE_URL --attribute-names VisibilityTimeout --query Attributes.VisibilityTimeout --output text
60
```

Change set loại này (`--deployment-mode REVERT_DRIFT`) cho thấy giá trị trước lấy từ trạng thái thật (`ACTUAL_STATE`, 120) và giá trị sau lấy từ template (60). Thực hiện xong, visibility timeout về lại 60. Terraform làm việc này mặc định: mỗi lần `plan`, Terraform đọc trạng thái thật và đề xuất đưa nó về đúng code.

##### 5.5. Rollback khi update lỗi

Template không giới hạn `MaxReceiveCount` (không có `MaxValue`), nên giá trị 5000 qua được bước kiểm tra template và chỉ bị SQS từ chối khi thật sự update:

```text
$ aws cloudformation deploy --stack-name todo-cfn --template-file cfn/queue.yaml --parameter-overrides MaxReceiveCount=5000 --tags Project=aws-lab

Waiting for changeset to be created..
Waiting for stack create/update to complete

aws: [ERROR]: Failed to create/update the stack. Run the following command
to fetch the list of events leading up to the failure
aws cloudformation describe-stack-events --stack-name todo-cfn
$ aws cloudformation describe-stack-events --stack-name todo-cfn --query "StackEvents[?Timestamp>=\`2026-12-14T16:50:40\`] | reverse(@)[].[Timestamp, LogicalResourceId, ResourceStatus, ResourceStatusReason]" --output text
2026-12-14T16:50:50.324000+00:00	todo-cfn	UPDATE_IN_PROGRESS	User Initiated
2026-12-14T16:50:52.827000+00:00	MainQueue	UPDATE_IN_PROGRESS	None
2026-12-14T16:50:53.551000+00:00	MainQueue	UPDATE_FAILED	Resource handler returned message: "Value {"maxReceiveCount":"5000","deadLetterTargetArn":"arn:aws:sqs:ap-southeast-1:111122223333:todo-cfn-notify-dlq"} for parameter RedrivePolicy is invalid. Reason: Invalid value for maxReceiveCount: 5000, valid values are from 1 to 1000 both inclusive. (Service: Sqs, Status Code: 400, Request ID: 29fcdb34-92be-529e-a128-b8aeb2131d71) (SDK Attempt Count: 1)" (RequestToken: c3833952-0da5-9a96-6542-17990c2f91fb, HandlerErrorCode: GeneralServiceException)
2026-12-14T16:50:53.827000+00:00	todo-cfn	UPDATE_ROLLBACK_IN_PROGRESS	The following resource(s) failed to update: [MainQueue]. 
2026-12-14T16:50:55.791000+00:00	MainQueue	UPDATE_IN_PROGRESS	None
2026-12-14T16:51:56.755000+00:00	MainQueue	UPDATE_COMPLETE	None
2026-12-14T16:51:57.051000+00:00	todo-cfn	UPDATE_ROLLBACK_COMPLETE_CLEANUP_IN_PROGRESS	None
2026-12-14T16:51:57.607000+00:00	todo-cfn	UPDATE_ROLLBACK_COMPLETE	None
$ aws cloudformation describe-stacks --stack-name todo-cfn --query "Stacks[0].[StackStatus, Parameters[?ParameterKey==\`MaxReceiveCount\`].ParameterValue | [0]]" --output text
UPDATE_ROLLBACK_COMPLETE	3
```

`MainQueue` update thất bại, CloudFormation tự **rollback** mọi thay đổi của lần update đó về trạng thái trước, và stack kết thúc ở `UPDATE_ROLLBACK_COMPLETE` với `MaxReceiveCount` vẫn là 3. Đây là khác biệt lớn với Terraform: Terraform dừng ở tài nguyên lỗi và giữ nguyên những gì đã tạo xong, ta phải tự sửa rồi apply lại.

![Tab Events của stack todo-cfn ở dạng timeline: thông báo MainQueue UPDATE_FAILED với lý do maxReceiveCount 5000 không hợp lệ (chỉ từ 1 tới 1000), thanh timeline của MainQueue gồm đoạn lỗi ngắn rồi đoạn rollback khoảng một phút](/assets/images/post_377/console-02-rollback.jpg)

Khi tạo stack mới mà lỗi, mặc định CloudFormation xoá mọi tài nguyên đã tạo (`ROLLBACK_COMPLETE`); tuỳ chọn `--disable-rollback` (hoặc "Preserve successfully provisioned resources" trên console) giữ lại để điều tra.

##### 5.6. Xoá stack, giữ DLQ

```text
$ aws cloudformation delete-stack --stack-name todo-cfn && aws cloudformation wait stack-delete-complete --stack-name todo-cfn
(DELETE_COMPLETE)
$ aws cloudformation describe-stack-events --stack-name <stack-id> --query "StackEvents[?contains(ResourceStatus, 'DELETE')] | reverse(@)[].[LogicalResourceId, ResourceStatus]" --output text   # stack đã xoá phải gọi bằng stack id
todo-cfn	DELETE_IN_PROGRESS
MainQueue	DELETE_IN_PROGRESS
MainQueue	DELETE_COMPLETE
DeadLetterQueue	DELETE_SKIPPED
todo-cfn	DELETE_COMPLETE
$ aws sqs list-queues --queue-name-prefix todo-cfn --query QueueUrls --output text
https://sqs.ap-southeast-1.amazonaws.com/111122223333/todo-cfn-notify-dlq
$ aws sqs delete-queue --queue-url https://sqs.ap-southeast-1.amazonaws.com/111122223333/todo-cfn-notify-dlq    # DLQ giữ lại, xoá tay
(đã xoá)
```

`MainQueue` bị xoá, còn `DeadLetterQueue` là `DELETE_SKIPPED` nhờ `DeletionPolicy: Retain`: stack biến mất nhưng DLQ vẫn còn, phòng khi trong đó có message cần xem. Tài nguyên được giữ lại không còn thuộc stack nào, nên phải nhớ xoá tay. Database production thường dùng `DeletionPolicy: Snapshot` hoặc `Retain` để một lệnh xoá stack nhầm không làm mất dữ liệu.

##### 5.7. Những phần khác của CloudFormation cho đề thi

| Tính năng | Dùng để |
|---|---|
| StackSets | Triển khai một template ra nhiều tài khoản và nhiều Region (kết hợp AWS Organizations ở Bài 50) |
| Nested stack | Một stack gọi stack con (`AWS::CloudFormation::Stack`), tái sử dụng template như module |
| Cross-stack reference | Stack A `Export` output, stack B dùng `!ImportValue`; không xoá được stack A khi còn stack dùng export đó |
| Stack policy | Chặn update hay replace một số tài nguyên quan trọng trong stack |
| Termination protection | Chặn xoá stack |
| `cfn-init`, `CreationPolicy`, `WaitCondition` | Cấu hình phần mềm trên EC2 khi khởi tạo, và chờ EC2 báo "đã sẵn sàng" mới đánh dấu tạo xong |
| Custom resource | Gọi một Lambda trong lúc tạo, update, xoá stack để làm việc CloudFormation không hỗ trợ sẵn |
| IaC generator | Quét tài nguyên đang có trong tài khoản và sinh template |

**AWS CDK** cho phép viết hạ tầng bằng TypeScript, Python, Java... rồi sinh ra template CloudFormation. **AWS SAM** là phần mở rộng của CloudFormation (`Transform: AWS::Serverless-2016-10-31`) với cú pháp ngắn gọn cho Lambda, API Gateway, DynamoDB.

#### 6. Terraform hay CloudFormation

| | Terraform | CloudFormation |
|---|---|---|
| Phạm vi | Nhiều nhà cung cấp: AWS, Cloudflare, GitHub, Datadog... | Chỉ AWS (và tài nguyên bên thứ ba qua registry) |
| State | Tự quản lý (S3, Terraform Cloud) | AWS giữ, không có file state |
| Khi lỗi giữa chừng | Dừng, giữ phần đã tạo | Tự rollback |
| Drift | Mỗi lần plan đều so với trạng thái thật | Phải chạy drift detection; sửa bằng drift-aware change set |
| Xem trước | `terraform plan` | Change set |
| Ngôn ngữ | HCL; module | YAML/JSON; nested stack, CDK |
| Hỗ trợ dịch vụ mới | Phụ thuộc provider cập nhật (thường nhanh) | Thường có ngay khi dịch vụ ra mắt |

Đề SAA chỉ hỏi CloudFormation. Ngoài thực tế, nhiều công ty dùng Terraform vì một công cụ quản lý được cả AWS lẫn các dịch vụ khác.

#### 7. Kiểm tra

**Mức 1, tự kiểm tra bằng script.** Chạy sau khi xoá stack CloudFormation và DLQ, trước khi xoá stack `iac`:

```text
$ bash lab/iac-48/check-48.sh
PASS  1. Bucket state bật versioning, chỉ nhận HTTPS
PASS  2. State của stack dynamodb nằm trên S3 (4136 byte), file local rỗng
PASS  3. Stack iac có 6 tài nguyên trong 2 module
PASS  4. todo-import (maxReceiveCount 3) và todo-export (5) đều có DLQ
PASS  5. Stack todo-cfn đã xoá, DLQ được giữ lại cũng đã xoá tay
Kết quả: 5 PASS, 0 FAIL
```

Lần chạy đầu tiên, ngay sau khi xoá DLQ, mục 5 báo `FAIL` vì `list-queues` vẫn còn trả về hàng đợi vừa xoá; khoảng một phút sau chạy lại thì đạt. SQS cần tới 60 giây để việc xoá hàng đợi có hiệu lực ở mọi nơi.

**Mức 2, tự làm lại.** Thêm một output `dlq_url` vào module và dùng nó trong stack `iac`. Chuyển stack `infra/auth` sang backend S3 rồi sửa `infra/apigw` đọc state của `auth` từ S3 thay vì từ file local.

**Mức 3, trả lời không cần console.** Vì sao bucket state cần versioning? Điều gì xảy ra nếu đổi tên một resource trong Terraform mà không có khối `moved`? CloudFormation xử lý thế nào khi update giữa chừng bị lỗi, khác Terraform ra sao?

#### 8. Dọn tài nguyên

Stack CloudFormation và DLQ được giữ lại đã xoá ở mục 5.6. Stack `infra/iac` (4 hàng đợi, policy) bị xoá:

```text
$ terraform -chdir=infra/iac destroy
Apply complete! Resources: 0 added, 0 changed, 7 destroyed.
```

Bucket `todo-tfstate-x6fsjy` và bảng `todos` được giữ cho Bài 49, nơi GitHub Actions chạy Terraform với state trên S3.

#### Tóm tắt

- State là thứ Terraform dùng để nối code với tài nguyên thật. Làm việc nhóm hay chạy trong CI thì state phải ở chỗ chung: backend S3 với versioning, mã hoá, chặn public, chỉ cho HTTPS.
- Từ Terraform 1.10, `use_lockfile = true` khoá state bằng file `.tflock` trên S3, không cần bảng DynamoDB. Lệnh thứ hai gặp khoá thì báo lỗi kèm thông tin người giữ khoá.
- Module gom tài nguyên lặp lại thành một khối có biến, validation và output. Khi đổi cấu trúc code, dùng khối `moved` để Terraform chỉ đổi địa chỉ trong state thay vì xoá và tạo lại.
- CloudFormation: template gồm Parameters, Mappings, Conditions, Resources (bắt buộc), Outputs. Change set để xem trước, `Replacement = True` nghĩa là tài nguyên bị tạo lại.
- Drift detection so tài nguyên thật với template; drift-aware change set đưa tài nguyên về đúng template. Update lỗi thì stack tự rollback. `DeletionPolicy: Retain` hay `Snapshot` bảo vệ dữ liệu khi xoá stack.
- StackSets triển khai nhiều tài khoản và Region; Export/ImportValue chia sẻ giá trị giữa các stack; CDK và SAM sinh ra template CloudFormation.

#### Góc ôn thi SAA

| Đề nói | Nghĩ ngay tới |
|---|---|
| Triển khai cùng hạ tầng lặp lại, nhất quán ở nhiều môi trường | CloudFormation template (hoặc CDK) |
| Xem trước thay đổi trước khi update stack | Change set |
| Tài nguyên bị sửa tay ngoài CloudFormation | Drift detection |
| Triển khai một template ra nhiều tài khoản, nhiều Region | CloudFormation StackSets |
| Giữ database khi xoá stack | `DeletionPolicy: Retain` hoặc `Snapshot` |
| Stack này dùng VPC ID của stack khác | Outputs với Export + `!ImportValue` |
| Chặn update nhầm tài nguyên quan trọng trong stack | Stack policy |
| EC2 cài phần mềm xong mới coi là tạo xong | `cfn-init` + `cfn-signal` với `CreationPolicy` |
| Làm việc CloudFormation không hỗ trợ khi tạo stack | Custom resource (Lambda) |
| Ứng dụng serverless, cú pháp ngắn gọn | AWS SAM |
| Viết hạ tầng bằng ngôn ngữ lập trình | AWS CDK |

#### Câu hỏi ôn tập

**1.** Hai kỹ sư cùng chạy `terraform apply` trên một stack từ hai máy, state lưu trên S3. Làm sao tránh việc hai lệnh ghi đè state của nhau, và nếu ai đó ghi hỏng state thì khôi phục thế nào?

<details markdown="1"><summary>Đáp án</summary>
Bật khoá state: với Terraform 1.10 trở lên dùng `use_lockfile = true` (file `.tflock` trên S3, ghi có điều kiện), phiên bản cũ hơn dùng bảng DynamoDB. Lệnh thứ hai gặp khoá sẽ dừng (hoặc chờ nếu đặt `-lock-timeout`). Bật S3 versioning cho bucket state để lấy lại phiên bản trước khi state bị ghi hỏng. Thêm mã hoá, Block Public Access và bucket policy chỉ cho HTTPS vì state có thể chứa dữ liệu nhạy cảm.
</details>

**2.** Một đội gom các resource Terraform đang chạy production vào một module mới. `terraform plan` báo sẽ xoá và tạo lại database. Vì sao, và làm sao tránh?

<details markdown="1"><summary>Đáp án</summary>
Chuyển vào module làm địa chỉ của resource trong state thay đổi (ví dụ `aws_db_instance.main` thành `module.db.aws_db_instance.main`); Terraform không biết đó là cùng một tài nguyên nên lên kế hoạch xoá cái cũ, tạo cái mới. Thêm khối `moved { from = ..., to = ... }` (hoặc chạy `terraform state mv`) để chỉ đổi địa chỉ trong state; plan sẽ báo "has moved to" và 0 thay đổi. Với tài nguyên quan trọng, thêm `prevent_destroy` để chặn những trường hợp tương tự.
</details>

**3.** Công ty muốn mọi tài khoản AWS trong tổ chức, ở cả 3 Region, đều có cùng một bộ CloudTrail, Config rule và IAM role cho đội bảo mật, kể cả tài khoản tạo sau này. Dùng gì?

<details markdown="1"><summary>Đáp án</summary>
CloudFormation StackSets với service-managed permissions tích hợp AWS Organizations: một template được triển khai ra các tài khoản trong các OU được chọn và các Region chỉ định, và tự động triển khai cho tài khoản mới gia nhập OU (automatic deployment).
</details>

**4.** Sau khi update stack CloudFormation, một kỹ sư sửa security group trực tiếp trên console để xử lý sự cố. Vài tuần sau, đội muốn biết tài nguyên nào khác với template. Làm gì, và lần update stack tiếp theo có tự sửa lại không?

<details markdown="1"><summary>Đáp án</summary>
Chạy drift detection trên stack: CloudFormation so cấu hình thật của từng tài nguyên với template và báo `MODIFIED`, `DELETED` hoặc `IN_SYNC`, kèm giá trị mong đợi và giá trị thực. Update bình thường chỉ so template mới với template cũ nên không tự sửa drift (thậm chí có thể báo "No changes"). Muốn đưa tài nguyên về đúng template thì dùng drift-aware change set, hoặc sửa template cho khớp thực tế nếu thay đổi tay là đúng.
</details>

**5.** Một stack CloudFormation chứa RDS database production. Đội lo một lệnh xoá stack nhầm sẽ làm mất dữ liệu, và lo một lần update đổi thuộc tính làm database bị thay thế. Nên cấu hình gì?

<details markdown="1"><summary>Đáp án</summary>
Đặt `DeletionPolicy: Snapshot` (hoặc `Retain`) cho database để xoá stack vẫn còn snapshot hay instance; `UpdateReplacePolicy: Snapshot` cho trường hợp update làm thay thế tài nguyên; bật termination protection cho stack; thêm stack policy từ chối `Update:Replace` và `Update:Delete` trên database; luôn tạo change set và kiểm tra cột Replacement trước khi thực hiện.
</details>

Bài 49 dựng CI/CD cho todo app: GitHub Actions dùng OIDC để nhận quyền AWS tạm thời không cần access key, build image và deploy API lên ECS, đưa frontend lên S3, và giới thiệu CodePipeline, CodeBuild, CodeDeploy cho đề thi.
