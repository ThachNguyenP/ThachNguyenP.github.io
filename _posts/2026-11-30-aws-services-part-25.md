---
layout: post
title:  "248. AWS cho backend developer (Bài 25: S3 phần 3: lifecycle, replication, Object Lock, event notification, file lớn)."
date:   2026-11-30 12:00:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, S3, Lifecycle, Replication, Object Lock, SQS, Terraform]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 25
---
Sau Bài 24, todo app đã có tính năng đính kèm file, bucket đóng kín và người dùng tải file qua presigned URL. Mọi thứ chạy tốt trong hôm nay, nhưng nếu để nguyên một năm, sẽ có vài vấn đề lộ ra.

Thứ nhất là **chi phí tăng dần**. File đính kèm của todo đã xong từ lâu hiếm khi được mở lại, nhưng vẫn nằm ở S3 Standard, hạng đắt nhất. Versioning (Bài 23) giữ mọi phiên bản cũ mãi mãi, và mỗi phiên bản đều tính tiền. Thứ hai là **rủi ro theo region**: S3 chép dữ liệu ra nhiều AZ, nhưng tất cả vẫn nằm ở Singapore. Thứ ba, một số dữ liệu như chứng từ kế toán phải được **giữ nguyên vẹn** trong nhiều năm theo luật, kể cả admin cũng không được xoá. Thứ tư, app muốn **phản ứng ngay** khi có file mới, ví dụ tạo ảnh thu nhỏ hay quét virus, mà không phải liên tục hỏi S3 "có gì mới không". Cuối cùng là **file lớn**: tải một file vài GB trong một request duy nhất vừa chậm vừa dễ hỏng giữa chừng.

S3 có sẵn một tính năng cho mỗi vấn đề trên, và bài này đi qua từng cái: **lifecycle rule** tự chuyển và tự xoá dữ liệu cũ, **replication** chép dữ liệu sang region khác, **Object Lock** khoá object không cho xoá, **event notification** báo cho app khi có file mới, và **multipart upload** cho file lớn. Đây là phần cuối trong ba bài về S3.

> **Trong bài này**
> - **Bạn sẽ làm được:** tạo lifecycle rule trên console và hiểu vì sao CLI ghi đè toàn bộ rule; chép file đính kèm sang bucket ở Tokyo bằng replication và xem trạng thái PENDING, COMPLETED, REPLICA; khoá object bằng Object Lock ở chế độ governance, compliance và legal hold; nhận event vào hàng đợi SQS mỗi khi có file mới; tải file bằng multipart upload và đọc ETag dạng `-3`; làm lifecycle, replication và event bằng Terraform.
> - **Thời gian:** khoảng 60 phút.
> - **Chi phí:** gần như **0**. Vài file nhỏ được chép sang Tokyo (phí truyền dữ liệu giữa region chỉ vài KB), một file 20 MB trong vài giờ, và vài chục message SQS nằm trong free tier.
> - **Cần có:** stack `infra/s3` và bucket `todo-tf-files-...` từ Bài 23 và 24.
> - **Đề thi SAA-C03:** thuộc D2 (khả năng phục hồi), D3 (hiệu năng) và D4 (chi phí). Đề rất hay hỏi: lifecycle chuyển class theo số ngày, CRR và SRR cùng điều kiện của chúng, Object Lock governance và compliance, S3 Glacier Vault Lock, gửi event sang SQS/SNS/Lambda/EventBridge, multipart upload và Transfer Acceleration.

> **Thuật ngữ trong bài**
> - **Lifecycle rule**: luật tự động áp cho object theo tuổi, gồm **transition** (chuyển sang storage class khác) và **expiration** (xoá).
> - **Current version / noncurrent version**: trong bucket có versioning, phiên bản mới nhất là current, các phiên bản cũ hơn là noncurrent.
> - **CRR / SRR** (Cross-Region / Same-Region Replication): tự chép object sang một bucket khác, ở region khác hoặc cùng region.
> - **WORM** (Write Once Read Many): ghi một lần, đọc nhiều lần, không sửa không xoá.
> - **Retention period**: khoảng thời gian một phiên bản object bị khoá.
> - **Legal hold**: khoá không có thời hạn, giữ tới khi có người gỡ ra.
> - **Event notification**: S3 gửi một message mô tả sự kiện (object mới, object bị xoá...) tới SQS, SNS, Lambda hoặc EventBridge.
> - **Multipart upload**: chia một file thành nhiều phần, tải từng phần riêng (có thể song song), rồi ghép lại thành một object.

#### 1. Lifecycle rule: tự chuyển và tự xoá dữ liệu cũ

Bài 23 đã giới thiệu các storage class: class càng rẻ thì lấy dữ liệu càng đắt hoặc càng chậm. Nhưng không ai muốn tự tay chuyển từng file sang class rẻ hơn khi nó đủ cũ. **Lifecycle rule** làm việc này tự động: bạn mô tả "object nào, sau bao nhiêu ngày, thì làm gì", và S3 tự áp dụng mỗi ngày.

##### 1.1. Một lifecycle rule gồm những gì

Mỗi rule có một **phạm vi** (áp cho cả bucket, hoặc lọc theo prefix, tag, kích thước object) và một hay nhiều **hành động**:

| Hành động | Làm gì | Ví dụ trong todo app |
|---|---|---|
| **Transition current versions** | Chuyển phiên bản hiện tại sang class khác sau N ngày kể từ khi tạo | File đính kèm sang Standard-IA sau 30 ngày, sang Glacier Instant Retrieval sau 90 ngày |
| **Transition noncurrent versions** | Chuyển các phiên bản cũ sang class khác sau N ngày kể từ khi chúng thành cũ | Phiên bản cũ sang Glacier sau 30 ngày |
| **Expire current versions** | Xoá phiên bản hiện tại sau N ngày. Bucket có versioning thì chỉ thêm delete marker | File tạm trong `tmp/` tự xoá sau 1 ngày |
| **Permanently delete noncurrent versions** | Xoá hẳn các phiên bản cũ sau N ngày, có thể giữ lại K phiên bản mới nhất | Giữ phiên bản cũ 30 ngày để kịp phát hiện xoá nhầm, rồi xoá |
| **Delete expired delete markers** | Dọn các delete marker không còn phiên bản nào phía sau | Giữ danh sách object gọn gàng |
| **Delete incomplete multipart uploads** | Huỷ các lần tải multipart bỏ dở sau N ngày | Phần dữ liệu tải dở cũng tính tiền (mục 8) |

Lifecycle có vài ràng buộc mà đề thi rất hay hỏi:

- Transition chỉ đi **"xuống"**, từ class đắt sang class rẻ (Standard → Standard-IA → Glacier...), không đi ngược lên.
- Object phải nằm ở Standard **ít nhất 30 ngày** mới được chuyển sang Standard-IA hay One Zone-IA.
- Mặc định, object **nhỏ hơn 128 KB** không được transition, vì phí chuyển (tính theo request) có thể lớn hơn tiền tiết kiệm được.
- Lifecycle chạy **bất đồng bộ**, thường mỗi ngày một lần, nên object không đổi class đúng từng phút. Nhưng S3 tính tiền như thể hành động đã xảy ra đúng hạn.
- Thời gian lưu tối thiểu của class đích vẫn áp dụng (Bài 23): chuyển sang Glacier rồi xoá sau 10 ngày vẫn bị tính đủ 90 ngày.

##### 1.2. Tạo rule trên console

Ta tạo một rule cho file đính kèm của todo app trên bucket `todo-tf-files-...`. Mở bucket, tab **Management**, mục **Lifecycle rules**, bấm **Create lifecycle rule**. Phần đầu đặt tên rule và phạm vi:

![Create lifecycle rule: tên attachments-tiering, phạm vi Limit the scope of this rule using one or more filters, Prefix attachments/]({{ site.baseurl }}/assets/images/post_248/console-01-lifecycle-scope.jpg)

Phần dưới chọn các hành động. Ta chọn ba hành động: chuyển phiên bản hiện tại sang Standard-IA sau 30 ngày rồi Glacier Instant Retrieval sau 90 ngày; xoá hẳn phiên bản cũ sau 30 ngày nhưng giữ lại 3 phiên bản mới nhất; và huỷ các lần tải multipart bỏ dở sau 7 ngày. Khi chọn transition, console bắt tích vào ô xác nhận rằng mỗi lần chuyển đều tính phí request. Cuối form, mục **Review** vẽ lại dòng thời gian của rule:

![Review transition and expiration actions: Day 0 objects uploaded, Day 30 move to Standard-IA, Day 90 move to Glacier Instant Retrieval; noncurrent Day 30 giữ 3 phiên bản mới nhất, xoá phần còn lại]({{ site.baseurl }}/assets/images/post_248/console-02-lifecycle-review.jpg)

Bảng dưới tóm tắt các ô đã điền:

| Ô | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| **Lifecycle rule name** | Tên để nhận ra rule | `attachments-tiering` | |
| **Rule scope** | Áp cho cả bucket hay chỉ một phần | Lọc theo prefix | Áp cả bucket khi mọi dữ liệu có cùng vòng đời |
| **Prefix** | Chỉ object có key bắt đầu bằng chuỗi này | `attachments/` | Lọc theo tag khi dữ liệu cùng vòng đời nằm rải rác ở nhiều prefix |
| **Transition current versions** | Các mốc chuyển class | Standard-IA ở ngày 30, Glacier Instant Retrieval ở ngày 90 | Dữ liệu gần như không đọc lại: chuyển thẳng sang Glacier Flexible Retrieval hay Deep Archive |
| **Days after objects become noncurrent** | Phiên bản cũ được giữ bao lâu | 30 ngày | Tăng nếu quy định yêu cầu giữ lịch sử lâu hơn |
| **Number of newer versions to retain** | Luôn giữ K phiên bản cũ mới nhất, bất kể tuổi | 3 | Để trống nếu chỉ cần giữ theo số ngày |
| **Delete incomplete multipart uploads** | Huỷ lần tải dở sau N ngày | 7 ngày | Gần như luôn nên bật, cho mọi bucket |

Bấm **Create rule**. Console quay về trang Lifecycle configuration và báo rule đã được thêm, kèm một dòng nhắc rằng cấu hình có thể cần một lúc mới cập nhật xong.

##### 1.3. Đọc lại bằng CLI, và một cái bẫy

Đọc lại cấu hình vừa tạo bằng CLI để thấy console đã lưu gì. Dùng lại các biến của Bài 24:

```bash
export AWS_PROFILE=admin AWS_REGION=ap-southeast-1
ACC=$(aws sts get-caller-identity --query Account --output text)
T=todo-tf-files-${ACC}-ap-southeast-1-an
aws s3api get-bucket-lifecycle-configuration --bucket $T
```

```
{
    "TransitionDefaultMinimumObjectSize": "all_storage_classes_128K",
    "Rules": [
        {
            "Expiration": {
                "ExpiredObjectDeleteMarker": false
            },
            "ID": "attachments-tiering",
            "Filter": {
                "Prefix": "attachments/"
            },
            "Status": "Enabled",
            "Transitions": [
                {
                    "Days": 30,
                    "StorageClass": "STANDARD_IA"
                },
                {
                    "Days": 90,
                    "StorageClass": "GLACIER_IR"
                }
            ],
            "NoncurrentVersionExpiration": {
                "NoncurrentDays": 30,
                "NewerNoncurrentVersions": 3
            },
            "AbortIncompleteMultipartUpload": {
                "DaysAfterInitiation": 7
            }
        }
    ]
}
```

Mỗi ô trên console ứng với một trường trong JSON. Dòng đầu `TransitionDefaultMinimumObjectSize` chính là quy tắc 128 KB ở mục 1.1.

Giờ ta muốn thêm một rule thứ hai: file trong `tmp/` (ví dụ file export CSV) tự xoá sau 1 ngày. Cách nghĩ tự nhiên là gọi `put-bucket-lifecycle-configuration` với rule mới. Nhưng một bucket chỉ có **một** lifecycle configuration, và lệnh `put` **thay thế toàn bộ** cấu hình đó:

```bash
cat > tmp-only.json <<EOF
{
  "Rules": [{
    "ID": "tmp-expire",
    "Filter": {"Prefix": "tmp/"},
    "Status": "Enabled",
    "Expiration": {"Days": 1},
    "NoncurrentVersionExpiration": {"NoncurrentDays": 1}
  }]
}
EOF
aws s3api put-bucket-lifecycle-configuration --bucket $T --lifecycle-configuration file://tmp-only.json
aws s3api get-bucket-lifecycle-configuration --bucket $T --query "Rules[].ID"
# chờ khoảng 20 giây
aws s3api get-bucket-lifecycle-configuration --bucket $T --query "Rules[].ID"
```

```
{
    "TransitionDefaultMinimumObjectSize": "all_storage_classes_128K"
}
[
    "attachments-tiering"
]
[
    "tmp-expire"
]
```

Kết quả cho thấy hai điều. Ngay sau lệnh `put`, đọc lại vẫn thấy rule cũ: cấu hình lifecycle cần vài giây để có hiệu lực ở mọi nơi. Khoảng 20 giây sau, chỉ còn `tmp-expire`, còn rule `attachments-tiering` vừa tạo trên console **đã mất**. Muốn thêm rule, bạn phải gửi lại **cả** rule cũ lẫn rule mới. File `lifecycle.json` gộp cả hai:

```json
{
  "Rules": [
    {
      "ID": "attachments-tiering",
      "Filter": { "Prefix": "attachments/" },
      "Status": "Enabled",
      "Transitions": [
        { "Days": 30, "StorageClass": "STANDARD_IA" },
        { "Days": 90, "StorageClass": "GLACIER_IR" }
      ],
      "NoncurrentVersionExpiration": { "NoncurrentDays": 30, "NewerNoncurrentVersions": 3 },
      "AbortIncompleteMultipartUpload": { "DaysAfterInitiation": 7 }
    },
    {
      "ID": "tmp-expire",
      "Filter": { "Prefix": "tmp/" },
      "Status": "Enabled",
      "Expiration": { "Days": 1 },
      "NoncurrentVersionExpiration": { "NoncurrentDays": 1 }
    }
  ]
}
```

Đặt lại cấu hình, rồi tải một file vào `tmp/` và xem metadata của nó:

```bash
aws s3api put-bucket-lifecycle-configuration --bucket $T --lifecycle-configuration file://lifecycle.json
aws s3api get-bucket-lifecycle-configuration --bucket $T --query "Rules[].ID"
echo "file tam" | aws s3 cp - s3://$T/tmp/export.csv
aws s3api head-object --bucket $T --key tmp/export.csv --query "{Expiration:Expiration,LastModified:LastModified}"
```

```
[
    "attachments-tiering",
    "tmp-expire"
]
{
    "Expiration": "expiry-date=\"Mon, 14 Dec 2026 00:00:00 GMT\", rule-id=\"tmp-expire\"",
    "LastModified": "2026-12-12T10:31:52+00:00"
}
```

Với các rule có expiration, S3 trả về trường `Expiration` cho biết **ngày object sẽ bị xoá** và **rule nào** gây ra. File được tạo lúc 10:31 ngày 12/12 (giờ UTC), rule nói 1 ngày, nhưng ngày xoá là 00:00 ngày **14/12**: S3 cộng số ngày rồi làm tròn lên nửa đêm UTC kế tiếp. Đây là cách nhanh nhất để kiểm tra một rule đã áp đúng vào object hay chưa, thay vì chờ tới ngày xoá.

Cái bẫy "ghi đè toàn bộ" cũng áp dụng cho Terraform: resource `aws_s3_bucket_lifecycle_configuration` sở hữu **toàn bộ** lifecycle của bucket. Đừng vừa dùng Terraform vừa thêm rule bằng tay trên console, vì lần `apply` sau sẽ xoá rule tay đó.

#### 2. Replication: chép dữ liệu sang region khác

S3 Standard chép dữ liệu ra ít nhất ba AZ, nên đủ an toàn trước sự cố một trung tâm dữ liệu. Nhưng tất cả vẫn nằm trong **một region**. Một số hệ thống cần thêm: bản sao ở region khác để khôi phục sau thảm hoạ, dữ liệu gần người dùng ở châu lục khác, hay bản sao ở một tài khoản riêng để kể cả khi tài khoản chính bị chiếm quyền thì dữ liệu vẫn còn. **Replication** làm việc này tự động.

##### 2.1. Replication hoạt động thế nào

Bạn đặt một **replication rule** trên bucket nguồn. Mỗi khi có object mới (hoặc phiên bản mới) khớp rule, S3 dùng một **IAM role** để đọc object ở nguồn và ghi một bản sao sang bucket đích, giữ nguyên key, metadata và version ID. Việc chép là **bất đồng bộ**: phần lớn object được chép trong vài giây tới vài phút.

| Loại | Đích | Dùng khi |
|---|---|---|
| **CRR** (Cross-Region Replication) | Bucket ở **region khác** | Khôi phục sau thảm hoạ, tuân thủ quy định về khoảng cách địa lý, giảm độ trễ cho người dùng ở xa |
| **SRR** (Same-Region Replication) | Bucket **cùng region** | Gom log từ nhiều bucket về một chỗ, chép dữ liệu production sang tài khoản test, giữ bản sao ở tài khoản khác |

Có một số điều kiện bắt buộc và hành vi cần nhớ, vì đề thi rất hay hỏi:

- Cả bucket nguồn và bucket đích đều phải **bật versioning**.
- S3 cần một IAM role có quyền đọc nguồn và ghi đích.
- Chỉ object **tạo sau khi bật rule** mới được chép. Object có sẵn phải dùng **S3 Batch Replication** để chép bù.
- **Delete marker** chỉ được chép nếu bạn bật tuỳ chọn đó. **Xoá theo version ID** (xoá vĩnh viễn) **không bao giờ** được chép, để một lệnh xoá có chủ đích xấu ở nguồn không xoá luôn bản sao.
- Replication **không bắc cầu**: A chép sang B, B chép sang C, thì object từ A không tự sang C.
- Bản sao có thể dùng storage class khác với nguồn, ví dụ Standard-IA cho bản dự phòng ít đọc.
- **S3 Replication Time Control (RTC)** cam kết chép 99,99% object trong 15 phút, có phí thêm, dùng khi có yêu cầu RPO rõ ràng.

##### 2.2. Code Terraform

Ta chép mọi file trong `attachments/` từ Singapore sang một bucket mới ở **Tokyo** (`ap-northeast-1`). Trong Terraform, mỗi provider chỉ làm việc với một region, nên cần thêm một provider thứ hai với `alias`. File `replication.tf` trong `infra/s3`:

```hcl
# ---------- Bài 25: replication sang Tokyo ----------
provider "aws" {
  alias   = "replica"
  region  = var.replica_region
  profile = var.aws_profile

  default_tags {
    tags = {
      Project   = "aws-lab"
      ManagedBy = "terraform"
    }
  }
}

variable "replica_region" {
  type    = string
  default = "ap-northeast-1"
}

# Bucket đích, ở region khác. Replication bắt buộc cả hai bucket bật versioning.
resource "aws_s3_bucket" "replica" {
  provider         = aws.replica
  bucket           = "${var.bucket_prefix}-replica-${data.aws_caller_identity.me.account_id}-${var.replica_region}-an"
  bucket_namespace = "account-regional"
  force_destroy    = true
}

resource "aws_s3_bucket_versioning" "replica" {
  provider = aws.replica
  bucket   = aws_s3_bucket.replica.id

  versioning_configuration {
    status = "Enabled"
  }
}

# Role mà S3 dùng để đọc bucket nguồn và ghi vào bucket đích.
data "aws_iam_policy_document" "s3_assume" {
  statement {
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["s3.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "replication" {
  name               = "todo-s3-replication"
  assume_role_policy = data.aws_iam_policy_document.s3_assume.json
}

data "aws_iam_policy_document" "replication" {
  statement {
    sid       = "ReadSourceConfig"
    actions   = ["s3:GetReplicationConfiguration", "s3:ListBucket"]
    resources = [aws_s3_bucket.files.arn]
  }

  statement {
    sid = "ReadSourceObjects"
    actions = [
      "s3:GetObjectVersionForReplication",
      "s3:GetObjectVersionAcl",
      "s3:GetObjectVersionTagging",
    ]
    resources = ["${aws_s3_bucket.files.arn}/*"]
  }

  statement {
    sid       = "WriteReplica"
    actions   = ["s3:ReplicateObject", "s3:ReplicateDelete", "s3:ReplicateTags"]
    resources = ["${aws_s3_bucket.replica.arn}/*"]
  }
}

resource "aws_iam_role_policy" "replication" {
  name   = "replicate-todo-files"
  role   = aws_iam_role.replication.id
  policy = data.aws_iam_policy_document.replication.json
}

resource "aws_s3_bucket_replication_configuration" "files" {
  bucket = aws_s3_bucket.files.id
  role   = aws_iam_role.replication.arn

  rule {
    id     = "attachments-to-tokyo"
    status = "Enabled"

    filter {
      prefix = "attachments/"
    }

    # Xoá thường (delete marker) ở nguồn cũng được chép sang đích.
    delete_marker_replication {
      status = "Enabled"
    }

    destination {
      bucket        = aws_s3_bucket.replica.arn
      storage_class = "STANDARD_IA" # bản sao dự phòng, ít đọc
    }
  }

  # Cả hai bucket phải bật versioning trước khi đặt replication.
  depends_on = [aws_s3_bucket_versioning.files, aws_s3_bucket_versioning.replica]
}

output "replica_bucket" { value = aws_s3_bucket.replica.bucket }
```

Các khối chính và vai trò của chúng:

| Khối | Vai trò | Ghi chú |
|---|---|---|
| `provider "aws"` với `alias = "replica"` | Provider thứ hai, làm việc với Tokyo | Resource nào cần ở Tokyo thì ghi `provider = aws.replica` |
| `aws_s3_bucket.replica` + versioning | Bucket đích, cũng ở account regional namespace | Đuôi tên mang region `ap-northeast-1` |
| `aws_iam_role.replication` | Role mà **dịch vụ S3** được assume (`s3.amazonaws.com`) | Giống role của EC2 ở Bài 6, chỉ khác principal |
| Policy `ReadSource...` | Đọc cấu hình replication và các phiên bản object ở nguồn | `GetObjectVersionForReplication` là quyền riêng cho việc chép |
| Policy `WriteReplica` | Ghi bản sao và delete marker vào đích | Nếu đích ở tài khoản khác, bucket đích còn cần bucket policy cho role này |
| `delete_marker_replication` | Chép cả delete marker | Tắt nếu muốn bản sao giữ nguyên kể cả khi nguồn bị xoá thường |
| `destination.storage_class` | Class của bản sao | Standard-IA rẻ hơn cho bản dự phòng |

#### 3. Event notification: báo cho app khi có file mới

Khi người dùng tải ảnh lên, todo app có thể muốn làm thêm vài việc: tạo ảnh thu nhỏ, quét virus, cập nhật số file đính kèm của todo. Cách tệ là cho app định kỳ liệt kê bucket để tìm file mới. Cách tốt là để S3 **chủ động báo** mỗi khi có sự kiện.

##### 3.1. Các đích nhận event

S3 gửi event tới bốn loại đích:

| Đích | Hợp với | Bài |
|---|---|---|
| **SQS queue** | Một worker xử lý tuần tự, có thể thử lại; event không mất nếu worker đang dừng | Bài 44 |
| **SNS topic** | Gửi một event tới nhiều nơi cùng lúc (fan-out), hoặc gửi email | Bài 45 |
| **Lambda function** | Chạy một đoạn code ngắn ngay khi có file, không cần máy chờ sẵn | Bài 41, 42 |
| **EventBridge** | Lọc event phức tạp hơn, gửi tới hơn 20 loại đích, lưu và phát lại event. Bật một công tắc cho cả bucket | Bài 45 |

Các loại sự kiện hay dùng là `s3:ObjectCreated:*` (có object mới, gồm Put, Post, Copy và CompleteMultipartUpload), `s3:ObjectRemoved:*` (object bị xoá), `s3:ObjectRestore:*` (restore từ Glacier xong, xem Bài 23) và `s3:Replication:*` (lỗi hay trễ replication). Mỗi cấu hình có thể lọc theo **prefix** và **suffix** của key, ví dụ chỉ file `.jpg` trong `attachments/`.

S3 gửi event theo kiểu **at-least-once**: hầu hết event đến đúng một lần trong vài giây, nhưng đôi khi một event đến hai lần. Code xử lý event phải chịu được việc nhận trùng.

##### 3.2. Code Terraform

Bài này dùng SQS vì dễ quan sát nhất: event nằm chờ trong hàng đợi, ta đọc ra bằng CLI. SQS sẽ được học kỹ ở Bài 44; ở đây chỉ cần biết hàng đợi là nơi giữ message cho tới khi có người đọc. File `events.tf`:

```hcl
# ---------- Bài 25: event notification sang SQS ----------
# Mỗi khi có file đính kèm mới, S3 gửi một message vào hàng đợi.
# Một worker (Bài 44) sẽ đọc hàng đợi để tạo ảnh thu nhỏ, quét virus...
resource "aws_sqs_queue" "uploads" {
  name                      = "todo-attachment-uploads"
  message_retention_seconds = 86400 # giữ message 1 ngày
}

# Queue policy: cho phép S3, và chỉ từ đúng bucket này, gửi message vào hàng đợi.
data "aws_iam_policy_document" "uploads_queue" {
  statement {
    sid       = "AllowS3FromTodoBucket"
    actions   = ["sqs:SendMessage"]
    resources = [aws_sqs_queue.uploads.arn]

    principals {
      type        = "Service"
      identifiers = ["s3.amazonaws.com"]
    }

    condition {
      test     = "ArnEquals"
      variable = "aws:SourceArn"
      values   = [aws_s3_bucket.files.arn]
    }

    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [data.aws_caller_identity.me.account_id]
    }
  }
}

resource "aws_sqs_queue_policy" "uploads" {
  queue_url = aws_sqs_queue.uploads.id
  policy    = data.aws_iam_policy_document.uploads_queue.json
}

# Ghi chú: một bucket chỉ có MỘT notification configuration; resource này sở hữu toàn bộ.
resource "aws_s3_bucket_notification" "files" {
  bucket = aws_s3_bucket.files.id

  queue {
    id            = "new-attachment"
    queue_arn     = aws_sqs_queue.uploads.arn
    events        = ["s3:ObjectCreated:*"]
    filter_prefix = "attachments/"
  }

  # S3 kiểm tra quyền gửi vào queue ngay lúc đặt cấu hình.
  depends_on = [aws_sqs_queue_policy.uploads]
}

output "uploads_queue_url" { value = aws_sqs_queue.uploads.id }
```

Điểm quan trọng nhất là **queue policy**. Khác với replication (S3 assume một role), event notification không dùng role: S3 gửi message bằng danh tính dịch vụ `s3.amazonaws.com`, nên chính hàng đợi phải cho phép điều đó. Hai điều kiện `aws:SourceArn` và `aws:SourceAccount` đảm bảo chỉ đúng bucket của bạn gửi được, chứ không phải bucket bất kỳ của ai đó cũng dùng S3. Nếu thiếu policy này, lệnh đặt notification sẽ bị S3 từ chối ngay, vì S3 thử gửi một message kiểm tra lúc đặt cấu hình.

Cuối cùng, file `lifecycle.tf` đưa hai lifecycle rule ở mục 1 vào Terraform, với nội dung giống hệt `lifecycle.json`:

```hcl
# ---------- Bài 25: lifecycle ----------
# Ghi chú: một bucket chỉ có MỘT lifecycle configuration; resource này sở hữu toàn bộ các rule.
resource "aws_s3_bucket_lifecycle_configuration" "files" {
  bucket = aws_s3_bucket.files.id

  rule {
    id     = "attachments-tiering"
    status = "Enabled"

    filter {
      prefix = "attachments/"
    }

    transition {
      days          = 30
      storage_class = "STANDARD_IA"
    }

    transition {
      days          = 90
      storage_class = "GLACIER_IR"
    }

    noncurrent_version_expiration {
      noncurrent_days           = 30
      newer_noncurrent_versions = 3
    }

    abort_incomplete_multipart_upload {
      days_after_initiation = 7
    }
  }

  rule {
    id     = "tmp-expire"
    status = "Enabled"

    filter {
      prefix = "tmp/"
    }

    expiration {
      days = 1
    }

    noncurrent_version_expiration {
      noncurrent_days = 1
    }
  }

  # Lifecycle trên bucket có versioning cần versioning bật trước.
  depends_on = [aws_s3_bucket_versioning.files]
}
```

#### 4. Apply

Ba file mới thêm 9 resource. `terraform init` cần chạy lại vì có provider alias mới:

```bash
cd infra/s3
terraform init
terraform plan -out tfplan
terraform apply tfplan
```

```
  # aws_iam_role.replication will be created
  # aws_iam_role_policy.replication will be created
  # aws_s3_bucket.replica will be created
  # aws_s3_bucket_lifecycle_configuration.files will be created
  # aws_s3_bucket_notification.files will be created
  # aws_s3_bucket_replication_configuration.files will be created
  # aws_s3_bucket_versioning.replica will be created
  # aws_sqs_queue.uploads will be created
  # aws_sqs_queue_policy.uploads will be created
Plan: 9 to add, 0 to change, 0 to destroy.

aws_iam_role.replication: Creation complete after 2s [id=todo-s3-replication]
aws_s3_bucket.replica: Creation complete after 3s [id=todo-tf-files-replica-111122223333-ap-northeast-1-an]
aws_iam_role_policy.replication: Creation complete after 1s [id=todo-s3-replication:replicate-todo-files]
aws_s3_bucket_versioning.replica: Creation complete after 2s [id=todo-tf-files-replica-111122223333-ap-northeast-1-an]
aws_s3_bucket_replication_configuration.files: Creation complete after 1s [id=todo-tf-files-111122223333-ap-southeast-1-an]
aws_sqs_queue.uploads: Creation complete after 26s [id=https://sqs.ap-southeast-1.amazonaws.com/111122223333/todo-attachment-uploads]
aws_sqs_queue_policy.uploads: Creation complete after 25s [id=https://sqs.ap-southeast-1.amazonaws.com/111122223333/todo-attachment-uploads]
aws_s3_bucket_notification.files: Creation complete after 1s [id=todo-tf-files-111122223333-ap-southeast-1-an]
aws_s3_bucket_lifecycle_configuration.files: Creation complete after 56s [id=todo-tf-files-111122223333-ap-southeast-1-an]
Apply complete! Resources: 9 added, 0 changed, 0 destroyed.
replica_bucket = "todo-tf-files-replica-111122223333-ap-northeast-1-an"
uploads_queue_url = "https://sqs.ap-southeast-1.amazonaws.com/111122223333/todo-attachment-uploads"
```

Lifecycle configuration mất gần một phút: provider AWS chờ tới khi đọc lại thấy đúng cấu hình mới, chính là độ trễ đã thấy ở mục 1.3. Như ở Bài 24, Terraform "tạo" lifecycle bằng cách ghi đè cấu hình đã đặt tay, với nội dung giống hệt.

Trên console, rule replication hiện ở tab **Management**, cùng chỗ với lifecycle:

![Replication rules (1): attachments-to-tokyo, Enabled, đích todo-tf-files-replica-...-ap-northeast-1-an ở Asia Pacific (Tokyo), Storage class Transition to Standard-IA]({{ site.baseurl }}/assets/images/post_248/console-03-replication.jpg)

Còn event notification nằm ở tab **Properties**, ngay trên công tắc gửi event sang EventBridge (đang tắt):

![Event notifications (1): new-attachment, All object create events, filter attachments/, đích SQS queue]({{ site.baseurl }}/assets/images/post_248/console-04-events.jpg)

#### 5. Thử replication

Đặt thêm hai biến cho bucket đích và hàng đợi, rồi tải một file mới vào `attachments/` và theo dõi trường `ReplicationStatus`:

```bash
R=todo-tf-files-replica-${ACC}-ap-northeast-1-an
Q=https://sqs.ap-southeast-1.amazonaws.com/${ACC}/todo-attachment-uploads
echo "Bien lai gui xe thang 12" > bien-lai.txt
aws s3 cp bien-lai.txt s3://$T/attachments/todo-4/bien-lai.txt
aws s3api head-object --bucket $T --key attachments/todo-4/bien-lai.txt --query "{Replication:ReplicationStatus,VersionId:VersionId}"
```

```
{
    "Replication": "PENDING",
    "VersionId": "CE8bkEm5rInNN_1rYnBFR5cSUaTfZacB"
}
```

`PENDING` nghĩa là S3 đã ghi nhận object cần chép nhưng chưa chép xong. Sau 15 giây, trạng thái vẫn là `PENDING` và bucket Tokyo chưa có file. Hỏi lại sau khoảng một phút, ở cả nguồn lẫn đích:

```bash
aws s3api head-object --bucket $T --key attachments/todo-4/bien-lai.txt --query "{Replication:ReplicationStatus,VersionId:VersionId,StorageClass:StorageClass}"
aws s3api head-object --bucket $R --region ap-northeast-1 --key attachments/todo-4/bien-lai.txt \
  --query "{Replication:ReplicationStatus,VersionId:VersionId,StorageClass:StorageClass}"
aws s3 cp s3://$R/attachments/todo-4/bien-lai.txt - --region ap-northeast-1
```

```
{
    "Replication": "COMPLETED",
    "VersionId": "CE8bkEm5rInNN_1rYnBFR5cSUaTfZacB",
    "StorageClass": null
}
{
    "Replication": "REPLICA",
    "VersionId": "CE8bkEm5rInNN_1rYnBFR5cSUaTfZacB",
    "StorageClass": "STANDARD_IA"
}
Bien lai gui xe thang 12
```

Object nguồn chuyển sang `COMPLETED`, còn bản ở Tokyo mang trạng thái `REPLICA`, nghĩa là nó là bản sao, không phải bản gốc. Hai bản có **cùng version ID**. Bản ở nguồn vẫn ở Standard (`null`, vì S3 không trả trường này cho Standard), còn bản sao ở Standard-IA theo đúng cấu hình. Nếu chép lỗi, trạng thái sẽ là `FAILED`.

Tiếp theo, so sánh nội dung hai bucket để thấy object nào được chép:

```bash
aws s3 ls s3://$T/attachments/ --recursive
aws s3 ls s3://$R/attachments/ --recursive --region ap-northeast-1
```

```
2026-12-12 17:21:02      27795 attachments/todo-1/3582c3dc-anh_chup_hoa_don.jpg
2026-12-12 17:22:02         30 attachments/todo-1/4399c08f-ghi-chu.txt
2026-12-12 17:30:51         22 attachments/todo-3/hoa-don-nuoc.txt
2026-12-12 17:34:37         24 attachments/todo-4/bao-hanh.txt
2026-12-12 17:37:14         21 attachments/todo-4/bao-hiem.txt
2026-12-12 17:36:36         24 attachments/todo-5/test-event.txt

2026-12-12 17:34:37         24 attachments/todo-4/bao-hanh.txt
2026-12-12 17:37:14         21 attachments/todo-4/bao-hiem.txt
2026-12-12 17:36:36         24 attachments/todo-5/test-event.txt
```

(Lệnh chạy sau khi đã xoá `bien-lai.txt` ở bước kế tiếp, và sau khi tải thêm vài file khi thử event ở mục 6.) Ba file đầu ở nguồn, tải lên từ Bài 24 và mục 1.3, **không** có ở Tokyo vì chúng tồn tại trước khi có rule. Chỉ những file tải sau 17:33 mới được chép. Muốn chép bù dữ liệu cũ, dùng **S3 Batch Replication**.

Cuối cùng là hai kiểu xoá. Xoá thường `bien-lai.txt` ở nguồn (thêm delete marker), rồi xem các phiên bản ở Tokyo:

```bash
aws s3 rm s3://$T/attachments/todo-4/bien-lai.txt
aws s3api list-object-versions --bucket $R --region ap-northeast-1 --prefix attachments/todo-4/bien-lai.txt \
  --query "{Versions:Versions[].[VersionId,IsLatest],DeleteMarkers:DeleteMarkers[].[VersionId,IsLatest]}"
```

```
{
    "Versions": [
        [
            "CE8bkEm5rInNN_1rYnBFR5cSUaTfZacB",
            false
        ]
    ],
    "DeleteMarkers": [
        [
            "iSErSxAfp4iRgkNF12S6THXnTn2MQXpg",
            true
        ]
    ]
}
```

Delete marker đã được chép sang Tokyo nhờ `delete_marker_replication`, nên file cũng "biến mất" ở bản sao, nhưng phiên bản gốc vẫn còn bên dưới. Giờ xoá **vĩnh viễn** một phiên bản của `bao-hanh.txt` ở nguồn bằng version ID:

```bash
V=$(aws s3api head-object --bucket $T --key attachments/todo-4/bao-hanh.txt --query VersionId --output text)
aws s3api delete-object --bucket $T --key attachments/todo-4/bao-hanh.txt --version-id $V
# chờ khoảng 30 giây
aws s3api list-object-versions --bucket $T --prefix attachments/todo-4/bao-hanh.txt --query "length(Versions || \`[]\`)"
aws s3 cp s3://$R/attachments/todo-4/bao-hanh.txt - --region ap-northeast-1
```

```
{
    "VersionId": "z4vpskIh6UmkwafRVORNoA1tNL6TNvrz"
}
0
Phieu bao hanh may giat
```

Ở nguồn, file không còn phiên bản nào. Nhưng bản ở Tokyo vẫn đọc được bình thường: xoá theo version ID không được chép. Đây chính là lý do replication sang một bucket (tốt hơn nữa là một tài khoản) khác là lớp bảo vệ tốt trước việc xoá có chủ đích.

#### 6. Thử event notification

Ngay sau `terraform apply`, hàng đợi đã có sẵn một message. Đọc nó ra:

```bash
aws sqs receive-message --queue-url $Q --wait-time-seconds 5 --query "Messages[].Body" --output text
```

```
{"Service":"Amazon S3","Event":"s3:TestEvent","Time":"2026-12-12T10:33:23.510Z","Bucket":"todo-tf-files-111122223333-ap-southeast-1-an","RequestId":"A2ZDP7DJMXFD6P1E","HostId":"..."}
```

Đây là `s3:TestEvent`, message mà S3 gửi lúc đặt cấu hình để kiểm tra nó có quyền ghi vào hàng đợi hay không. Code xử lý event thật nên bỏ qua loại message này.

Có một điều tôi gặp khi thử: hai lần tải file vào `attachments/` trong khoảng 2 phút đầu sau khi apply **không** sinh ra event nào, dù cấu hình đã đúng và replication vẫn chép bình thường. Từ lần tải thứ ba (khoảng 3 phút sau apply), event bắt đầu đến đều đặn. Giống lifecycle, cấu hình notification cần một lúc mới có hiệu lực. Đừng kết luận cấu hình sai chỉ vì vài event đầu tiên không tới.

Khi đã ổn định, xoá sạch hàng đợi rồi tải hai file: một vào `attachments/`, một vào `docs/`:

```bash
aws sqs purge-queue --queue-url $Q
echo "Hop dong bao hiem xe" > bao-hiem.txt
aws s3 cp bao-hiem.txt s3://$T/attachments/todo-4/bao-hiem.txt --quiet
aws s3 cp bao-hiem.txt s3://$T/docs/khong-co-event.txt --quiet
aws sqs receive-message --queue-url $Q --wait-time-seconds 20 --max-number-of-messages 10 \
  --query "Messages[0].Body" --output text | python3 -m json.tool
aws sqs receive-message --queue-url $Q --wait-time-seconds 10 --max-number-of-messages 10 --query "length(Messages || \`[]\`)"
```

```
{
    "Records": [
        {
            "eventVersion": "2.7",
            "eventSource": "aws:s3",
            "awsRegion": "ap-southeast-1",
            "eventTime": "2026-12-12T10:37:14.008Z",
            "eventName": "ObjectCreated:Put",
            "userIdentity": {
                "principalId": "AWS:AROA...:..."
            },
            "requestParameters": {
                "sourceIPAddress": "14.191.x.x"
            },
            "responseElements": {
                "x-amz-request-id": "ZRR42A94ATBB4WWB",
                "x-amz-id-2": "..."
            },
            "s3": {
                "s3SchemaVersion": "1.0",
                "configurationId": "new-attachment",
                "bucket": {
                    "name": "todo-tf-files-111122223333-ap-southeast-1-an",
                    "ownerIdentity": {
                        "principalId": "AWS:AROA...:..."
                    },
                    "arn": "arn:aws:s3:::todo-tf-files-111122223333-ap-southeast-1-an"
                },
                "object": {
                    "key": "attachments/todo-4/bao-hiem.txt",
                    "size": 21,
                    "eTag": "3276b8b21be028f58670f96e5587cab2",
                    "versionId": "BzAEBA.adObisAU_H1YUNh_R1EldkNdN",
                    "sequencer": "006B1D23D9F23067BE"
                }
            }
        }
    ]
}
0
```

Một event mang đủ thông tin để worker làm việc mà không cần hỏi lại S3:

| Trường | Ý nghĩa | Worker dùng để |
|---|---|---|
| `eventName` | Loại sự kiện: `ObjectCreated:Put` | Quyết định cách xử lý |
| `s3.configurationId` | Cấu hình nào sinh ra event (`new-attachment`) | Phân biệt khi một hàng đợi nhận từ nhiều cấu hình |
| `s3.bucket.name`, `s3.object.key` | Object nào | Tải object về xử lý. Key được URL-encode, cần decode trước khi dùng |
| `s3.object.size`, `eTag`, `versionId` | Kích thước, nội dung, phiên bản | Bỏ qua file quá lớn; xử lý đúng phiên bản dù sau đó file bị ghi đè |
| `s3.object.sequencer` | Số thứ tự của sự kiện trên cùng một key | Sắp xếp các event của cùng một key khi chúng tới không theo thứ tự |
| `userIdentity`, `sourceIPAddress` | Ai tải lên, từ đâu | Ghi log, kiểm toán |

Lệnh cuối trả về `0`: file trong `docs/` không sinh event vì không khớp `filter_prefix`.

#### 7. Object Lock: khoá object không cho xoá

Versioning (Bài 23) giúp lấy lại file bị xoá thường, nhưng ai có quyền `s3:DeleteObjectVersion` vẫn xoá vĩnh viễn được. Với dữ liệu mà luật yêu cầu giữ nguyên trong nhiều năm, như chứng từ kế toán hay hồ sơ y tế, cần một lớp mạnh hơn: **Object Lock**, mô hình WORM của S3.

##### 7.1. Các chế độ khoá

Object Lock khoá **từng phiên bản** object, không phải cả bucket. Có hai cách khoá, dùng riêng hoặc cùng lúc:

| Cách khoá | Thời hạn | Ai gỡ được | Dùng khi |
|---|---|---|---|
| **Retention, chế độ Governance** | Tới ngày `RetainUntilDate` | Người có quyền `s3:BypassGovernanceRetention` và gửi kèm header bypass | Bảo vệ khỏi xoá nhầm, nhưng admin vẫn cần lối thoát |
| **Retention, chế độ Compliance** | Tới ngày `RetainUntilDate` | **Không ai**, kể cả root, cho tới khi hết hạn. Không rút ngắn được, chỉ kéo dài được | Quy định pháp lý bắt buộc (SEC 17a-4, FINRA...) |
| **Legal hold** | Không thời hạn | Người có quyền `s3:PutObjectLegalHold` gỡ ra | Giữ dữ liệu trong lúc có vụ kiện hay điều tra, chưa biết tới khi nào |

Object Lock cần versioning, và bật cho bucket thì không tắt lại được. Bucket còn có thể đặt **default retention** để mọi object mới tự bị khoá theo một chế độ và số ngày.

Vì chế độ Compliance không gỡ được, **đừng** đặt default retention Compliance nhiều ngày cho bucket lab: bạn sẽ không xoá được bucket cho tới khi hết hạn. Lab dưới đây chỉ khoá Compliance đúng **3 phút**.

##### 7.2. Thử Governance

Object Lock nằm ở một bucket riêng. Tham số `--object-lock-enabled-for-bucket` bật Object Lock (và tự bật versioning) lúc tạo bucket:

```bash
L=todo-lock-${ACC}-ap-southeast-1-an
aws s3api create-bucket --bucket $L --bucket-namespace account-regional --object-lock-enabled-for-bucket \
  --create-bucket-configuration LocationConstraint=ap-southeast-1
aws s3api put-bucket-tagging --bucket $L --tagging "TagSet=[{Key=Project,Value=aws-lab}]"
aws s3api get-bucket-versioning --bucket $L
aws s3api get-object-lock-configuration --bucket $L
```

```
{
    "Location": "/todo-lock-111122223333-ap-southeast-1-an",
    "BucketArn": "arn:aws:s3:::todo-lock-111122223333-ap-southeast-1-an"
}
{
    "Status": "Enabled",
    "MFADelete": "Disabled"
}
{
    "ObjectLockConfiguration": {
        "ObjectLockEnabled": "Enabled"
    }
}
```

Versioning tự bật, và Object Lock ở trạng thái `Enabled` nhưng chưa có default retention. Tải một chứng từ lên, khoá Governance trong 1 ngày:

```bash
echo "Chung tu ke toan 2026" > chung-tu.txt
UNTIL=$(date -u -v+1d +%Y-%m-%dT%H:%M:%SZ)     # Linux: date -u -d '+1 day' ...
aws s3api put-object --bucket $L --key gov/chung-tu.txt --body chung-tu.txt \
  --object-lock-mode GOVERNANCE --object-lock-retain-until-date $UNTIL --query VersionId
aws s3api get-object-retention --bucket $L --key gov/chung-tu.txt
```

```
"WJ9Ii2AzGVDSKSe2jCHcHuAwvD.JUfhB"
{
    "Retention": {
        "Mode": "GOVERNANCE",
        "RetainUntilDate": "2026-12-13T10:39:35+00:00"
    }
}
```

Thử bốn việc theo thứ tự: xoá thường, xoá vĩnh viễn phiên bản đang bị khoá, rút ngắn thời hạn khoá, và cuối cùng xoá vĩnh viễn kèm `--bypass-governance-retention`:

```bash
V=WJ9Ii2AzGVDSKSe2jCHcHuAwvD.JUfhB
aws s3 rm s3://$L/gov/chung-tu.txt
aws s3api delete-object --bucket $L --key gov/chung-tu.txt --version-id $V
aws s3api put-object-retention --bucket $L --key gov/chung-tu.txt --version-id $V \
  --retention '{"Mode":"GOVERNANCE","RetainUntilDate":"2026-12-12T12:00:00Z"}'
aws s3api delete-object --bucket $L --key gov/chung-tu.txt --version-id $V --bypass-governance-retention
```

```
delete: s3://todo-lock-111122223333-ap-southeast-1-an/gov/chung-tu.txt

aws: [ERROR]: An error occurred (AccessDenied) when calling the DeleteObject operation: Access Denied because object protected by object lock.

aws: [ERROR]: An error occurred (AccessDenied) when calling the PutObjectRetention operation: Access Denied because object protected by object lock.

{
    "VersionId": "WJ9Ii2AzGVDSKSe2jCHcHuAwvD.JUfhB"
}
```

Bốn kết quả nói lên cách Object Lock hoạt động:

1. **Xoá thường thành công**, vì nó chỉ thêm delete marker; phiên bản bị khoá vẫn nằm nguyên bên dưới. Object Lock bảo vệ **phiên bản**, không ngăn việc "ẩn" object.
2. Xoá vĩnh viễn phiên bản bị từ chối: `object protected by object lock`, dù role của tôi là admin.
3. Rút ngắn thời hạn khoá cũng bị từ chối, nếu không, ai cũng có thể rút về một giây rồi xoá.
4. Kèm `--bypass-governance-retention`, xoá thành công, vì role admin có quyền `s3:BypassGovernanceRetention`. Đây là "lối thoát" của chế độ Governance. Trong thực tế, chỉ cấp quyền này cho rất ít người.

##### 7.3. Thử Compliance và legal hold

Chế độ Compliance khoá chặt hơn. Lần này khoá trong 3 phút, rồi thử cả bypass. Sau đó thử legal hold trên một file khác:

```bash
UNTIL=$(date -u -v+3M +%Y-%m-%dT%H:%M:%SZ)
CV=$(aws s3api put-object --bucket $L --key comp/chung-tu.txt --body chung-tu.txt \
  --object-lock-mode COMPLIANCE --object-lock-retain-until-date $UNTIL --query VersionId --output text)
aws s3api delete-object --bucket $L --key comp/chung-tu.txt --version-id $CV --bypass-governance-retention
aws s3api put-object-retention --bucket $L --key comp/chung-tu.txt --version-id $CV --bypass-governance-retention \
  --retention "{\"Mode\":\"GOVERNANCE\",\"RetainUntilDate\":\"$UNTIL\"}"

HV=$(aws s3api put-object --bucket $L --key hold/bien-ban.txt --body chung-tu.txt --query VersionId --output text)
aws s3api put-object-legal-hold --bucket $L --key hold/bien-ban.txt --legal-hold Status=ON
aws s3api get-object-legal-hold --bucket $L --key hold/bien-ban.txt
aws s3api delete-object --bucket $L --key hold/bien-ban.txt --version-id $HV --bypass-governance-retention
aws s3api put-object-legal-hold --bucket $L --key hold/bien-ban.txt --legal-hold Status=OFF
aws s3api delete-object --bucket $L --key hold/bien-ban.txt --version-id $HV
```

```
aws: [ERROR]: An error occurred (AccessDenied) when calling the DeleteObject operation: Access Denied because object protected by object lock.

aws: [ERROR]: An error occurred (AccessDenied) when calling the PutObjectRetention operation: Access Denied because object protected by object lock.

{
    "LegalHold": {
        "Status": "ON"
    }
}

aws: [ERROR]: An error occurred (AccessDenied) when calling the DeleteObject operation: Access Denied because object protected by object lock.

{
    "VersionId": "4qkNI8aS_colJYoZZszBmkQt0NWGzOrT"
}
```

Với Compliance, cả bypass lẫn việc hạ xuống Governance đều bị từ chối: không có lối thoát nào cho tới khi hết 3 phút. Với legal hold, bypass cũng không có tác dụng, vì legal hold không thuộc chế độ Governance. Chỉ khi gỡ legal hold (`Status=OFF`), lệnh xoá mới thành công.

Chờ qua thời điểm hết hạn (10:42:51 UTC), rồi thử xoá lại phiên bản Compliance, lần này không cần bypass:

```bash
aws s3api get-object-retention --bucket $L --key comp/chung-tu.txt --version-id $CV
aws s3api delete-object --bucket $L --key comp/chung-tu.txt --version-id $CV
```

```
{
    "Retention": {
        "Mode": "COMPLIANCE",
        "RetainUntilDate": "2026-12-12T10:42:51+00:00"
    }
}
{
    "VersionId": "0Uu4dkVPuFhqMKTCYAPf_gpcqWuIHqPR"
}
```

Hết hạn khoá, phiên bản xoá được như bình thường. Với retention 7 năm thật, bạn chỉ có cách chờ 7 năm, và vẫn trả tiền lưu trữ trong suốt thời gian đó.

Đề thi còn hay nhắc tới **S3 Glacier Vault Lock**, một cơ chế tương tự cho "vault" của dịch vụ Amazon S3 Glacier cũ (khác với các storage class Glacier trong S3): một policy WORM, khoá lại thì không sửa được nữa.

#### 8. File lớn: multipart upload

Tới giờ, mọi file trong series đều nhỏ và được tải lên bằng một request `PutObject` duy nhất. Với file lớn, cách đó có ba vấn đề: một request chỉ chở được tối đa **5 GB**; nếu mạng đứt ở 90%, phải tải lại từ đầu; và một kết nối TCP không tận dụng hết băng thông. **Multipart upload** giải quyết cả ba.

##### 8.1. Multipart hoạt động thế nào

Một lần tải multipart có ba bước: **khởi tạo** (`CreateMultipartUpload`, nhận một `UploadId`), **tải từng phần** (`UploadPart`, có thể song song và thử lại riêng từng phần), rồi **hoàn tất** (`CompleteMultipartUpload`, S3 ghép các phần thành một object). Các giới hạn cần nhớ:

| Giới hạn | Giá trị |
|---|---|
| Kích thước tối đa của một `PutObject` | 5 GB |
| Kích thước tối đa của một object | 5 TB |
| Số phần tối đa | 10.000 |
| Kích thước mỗi phần | 5 MB tới 5 GB, trừ phần cuối được nhỏ hơn 5 MB |
| Khuyến nghị dùng multipart | Từ khoảng 100 MB; bắt buộc với file trên 5 GB |

Bạn hiếm khi phải tự làm ba bước này. `aws s3 cp` và các SDK tự chuyển sang multipart khi file lớn hơn một ngưỡng (CLI mặc định 8 MB, chia phần 8 MB) và tải các phần song song.

##### 8.2. Để CLI tự làm

Tạo một file ngẫu nhiên 20 MB và tải vào `tmp/` (lifecycle sẽ tự xoá sau một ngày):

```bash
head -c 20971520 /dev/urandom > big.bin
time aws s3 cp big.bin s3://$T/tmp/big.bin --quiet
aws s3api head-object --bucket $T --key tmp/big.bin --query "{ETag:ETag,Size:ContentLength}"
aws s3api head-object --bucket $T --key tmp/big.bin --part-number 1 --query "{PartsCount:PartsCount,PartSize:ContentLength}"
md5 -q big.bin
```

```
real	0m2.431s

{
    "ETag": "\"09e0cb30e1f28640b37f8a4e25acee3d-3\"",
    "Size": 20971520
}
{
    "PartsCount": 3,
    "PartSize": 8388608
}
9595a09dfd6c9484d9d01252343cf1a0
```

ETag kết thúc bằng `-3` và **không** bằng MD5 của file. Đây là dấu hiệu object được tải bằng multipart với 3 phần: ETag lúc này là MD5 của chuỗi MD5 các phần, cộng số phần. Hỏi `head-object` kèm `--part-number 1` cho thấy đúng 3 phần, mỗi phần 8 MB (8388608 byte), phần cuối 4 MB. Vì vậy, đừng dùng ETag để so với MD5 của file khi file có thể được tải bằng multipart (Bài 23 đã nhắc).

##### 8.3. Tự làm từng bước, và lỗi phần quá nhỏ

Để thấy rõ từng bước và giới hạn 5 MB, tự tải hai phần: phần 1 chỉ 1 MB, phần 2 đúng 5 MB. Trước khi hoàn tất, liệt kê các lần tải đang dở:

```bash
split -b 5242880 big.bin part-               # cắt thành các phần 5 MB: part-aa, part-ab...
head -c 1048576 big.bin > small-part         # một phần 1 MB
UP=$(aws s3api create-multipart-upload --bucket $T --key tmp/manual.bin --query UploadId --output text)
E1=$(aws s3api upload-part --bucket $T --key tmp/manual.bin --upload-id $UP --part-number 1 --body small-part --query ETag --output text)
E2=$(aws s3api upload-part --bucket $T --key tmp/manual.bin --upload-id $UP --part-number 2 --body part-ab --query ETag --output text)
aws s3api list-multipart-uploads --bucket $T --query "Uploads[].{Key:Key,Initiated:Initiated}"
aws s3api list-parts --bucket $T --key tmp/manual.bin --upload-id $UP --query "Parts[].{Part:PartNumber,Size:Size}"
aws s3api complete-multipart-upload --bucket $T --key tmp/manual.bin --upload-id $UP \
  --multipart-upload "{\"Parts\":[{\"PartNumber\":1,\"ETag\":$E1},{\"PartNumber\":2,\"ETag\":$E2}]}"
```

```
[
    {
        "Key": "tmp/manual.bin",
        "Initiated": "2026-12-12T10:40:12+00:00"
    }
]
[
    {
        "Part": 1,
        "Size": 1048576
    },
    {
        "Part": 2,
        "Size": 5242880
    }
]

aws: [ERROR]: An error occurred (EntityTooSmall) when calling the CompleteMultipartUpload operation: Your proposed upload is smaller than the minimum allowed size
```

Hai phần đã nằm trong S3 (và đã tính tiền lưu trữ), nhưng chưa thành object nào: `aws s3 ls` sẽ không thấy `tmp/manual.bin`. Lệnh hoàn tất bị từ chối với `EntityTooSmall`, vì phần 1 không phải phần cuối mà lại nhỏ hơn 5 MB. S3 không tự xoá các phần này. Chúng sẽ nằm đó (và tính tiền) cho tới khi bạn huỷ:

```bash
aws s3api abort-multipart-upload --bucket $T --key tmp/manual.bin --upload-id $UP
aws s3api list-multipart-uploads --bucket $T --query "length(Uploads || \`[]\`)"
```

```
0
```

Trong thực tế, app bị tắt giữa chừng hay mạng đứt sẽ để lại những lần tải dở mà không ai nhớ mà huỷ. Đó là lý do hành động **Delete incomplete multipart uploads** ở mục 1.2 nên có trong lifecycle của mọi bucket.

##### 8.4. Tải nhanh hơn

Ngoài multipart, S3 có thêm hai cách tăng tốc mà đề thi hay hỏi:

- **S3 Transfer Acceleration**: client tải lên edge location gần nhất của CloudFront, rồi dữ liệu đi tới bucket qua mạng riêng của AWS. Hợp khi người dùng ở xa region của bucket. Bật ở tab Properties, rồi dùng endpoint `<bucket>.s3-accelerate.amazonaws.com`; có phí thêm theo GB.
- **Byte-range fetch**: khi đọc, gửi header `Range` để tải song song nhiều đoạn của một object lớn, hoặc chỉ đọc phần đầu file (ví dụ header của một file video).

#### 9. Kiểm tra

Như các bài trước, kiểm tra theo ba mức. Phần "thử thật" đã làm ở các mục 5 tới 8, nên ở đây chỉ cần đọc lại cấu hình và hỏi AWS.

##### 9.1. Đọc lại cấu hình

```bash
aws s3api get-bucket-lifecycle-configuration --bucket $T --query "Rules[].ID"
aws s3api get-bucket-replication --bucket $T \
  --query "ReplicationConfiguration.Rules[0].{ID:ID,Status:Status,Prefix:Filter.Prefix,Dest:Destination.Bucket,Class:Destination.StorageClass,DeleteMarkers:DeleteMarkerReplication.Status}"
aws s3api get-bucket-notification-configuration --bucket $T --query "QueueConfigurations[].{Id:Id,Events:Events,Filter:Filter.Key.FilterRules}"
terraform -chdir=infra/s3 plan -detailed-exitcode >/dev/null; echo "plan exit=$?"
```

```
[
    "attachments-tiering",
    "tmp-expire"
]
{
    "ID": "attachments-to-tokyo",
    "Status": "Enabled",
    "Prefix": "attachments/",
    "Dest": "arn:aws:s3:::todo-tf-files-replica-111122223333-ap-northeast-1-an",
    "Class": "STANDARD_IA",
    "DeleteMarkers": "Enabled"
}
[
    {
        "Id": "new-attachment",
        "Events": [
            "s3:ObjectCreated:*"
        ],
        "Filter": [
            {
                "Name": "Prefix",
                "Value": "attachments/"
            }
        ]
    }
]
plan exit=0
```

Hai lifecycle rule, một replication rule sang Tokyo có chép delete marker, một cấu hình event cho `attachments/`, và Terraform không thấy lệch.

##### 9.2. Hỏi AWS

Ba câu hỏi nhanh: bucket đích có bật versioning (điều kiện của replication) không, hàng đợi còn message nào bị bỏ lại không, và còn lần tải multipart nào dở dang không:

```bash
aws s3api get-bucket-versioning --bucket $R --region ap-northeast-1 --query Status --output text
aws sqs get-queue-attributes --queue-url $Q --attribute-names ApproximateNumberOfMessages --query Attributes
aws s3api list-multipart-uploads --bucket $T --query "length(Uploads || \`[]\`)"
```

```
Enabled
{
    "ApproximateNumberOfMessages": "1"
}
0
```

Bucket Tokyo vẫn bật versioning, không còn multipart nào dở dang (lần tải ở mục 8.3 đã được huỷ). Hàng đợi còn **1** message: đó là event của `bao-hiem.txt` ở mục 6. Lệnh `receive-message` chỉ **mượn** message trong một khoảng thời gian (visibility timeout, mặc định 30 giây); nếu không gọi `delete-message`, message quay lại hàng đợi để được xử lý lại. Đây là cơ chế giúp worker bị chết giữa chừng không làm mất event, và sẽ được nói kỹ ở Bài 44.

#### Dọn tài nguyên

Đây là bài cuối dùng các bucket của Bài 23 tới 25, nên dọn hết. Stack Terraform có `force_destroy = true` ở cả hai bucket, nên `destroy` xoá được cả các phiên bản cũ và delete marker:

```bash
terraform -chdir=infra/s3 destroy
```

```
aws_s3_bucket_replication_configuration.files: Destruction complete after 1s
aws_s3_bucket_notification.files: Destruction complete after 1s
aws_iam_policy.app: Destruction complete after 1s
aws_s3_bucket_lifecycle_configuration.files: Destruction complete after 1s
aws_iam_role.replication: Destruction complete after 1s
aws_s3_bucket.replica: Destruction complete after 2s
aws_s3_bucket.files: Destruction complete after 2s
aws_sqs_queue.uploads: Destruction complete after 43s
...
Destroy complete! Resources: 18 destroyed.
```

18 resource gồm mọi thứ của Bài 23 (bucket, versioning, các khối cấu hình mặc định, object README), Bài 24 (bucket policy, CORS, IAM policy của app) và Bài 25 (lifecycle, replication, bucket Tokyo, role, hàng đợi, notification).

Bucket Object Lock tạo bằng CLI phải dọn bằng tay. Lúc này nó chỉ còn delete marker của `gov/chung-tu.txt` (mọi phiên bản bị khoá đều đã xoá ở mục 7). Dùng cùng cách gom phiên bản như Bài 23:

```bash
aws s3api list-object-versions --bucket $L --output json \
  --query "{Objects: [Versions[].{Key:Key,VersionId:VersionId}, DeleteMarkers[].{Key:Key,VersionId:VersionId}][] }" > lock-del.json
aws s3api delete-objects --bucket $L --delete file://lock-del.json --query "length(Deleted)"
aws s3api delete-bucket --bucket $L
```

```
1
```

Kiểm tra lần cuối không còn gì của lab S3:

```bash
aws s3api list-buckets --query "Buckets[?starts_with(Name, \`todo-\`)].Name"
aws iam list-policies --scope Local --query "Policies[?PolicyName==\`todo-attachments-s3\`].PolicyName"
aws sqs list-queues --queue-name-prefix todo- --query QueueUrls
```

```
[]
[]
null
```

Nếu bạn còn giữ bucket `todo-files-...` tạo trên console ở Bài 23 mà chưa dọn, làm theo phần Dọn tài nguyên của Bài 23. Các bản sao ở Standard-IA trong bucket Tokyo bị tính đủ 30 ngày lưu tối thiểu (và 128 KB tối thiểu mỗi object), nhưng với vài object thì tổng cộng không đáng kể.

#### Tóm tắt

- **Lifecycle rule** tự chuyển object xuống class rẻ hơn và tự xoá theo tuổi, lọc theo prefix, tag hay kích thước. Có hành động riêng cho phiên bản cũ, delete marker và multipart dở dang. Transition chỉ đi xuống, cần ít nhất 30 ngày trước khi sang IA, mặc định bỏ qua object dưới 128 KB.
- Một bucket chỉ có **một** lifecycle configuration và **một** notification configuration: `put` bằng CLI hay resource Terraform đều **ghi đè toàn bộ**. Cả hai cần vài giây tới vài phút mới có hiệu lực.
- **Replication** (CRR khác region, SRR cùng region) cần versioning ở cả hai bucket và một IAM role cho S3. Chỉ chép object mới (dữ liệu cũ dùng Batch Replication); chép delete marker nếu bật; **không** chép xoá theo version ID; không bắc cầu. Trạng thái: `PENDING`, `COMPLETED`, `FAILED` ở nguồn, `REPLICA` ở đích.
- **Object Lock** khoá từng phiên bản theo mô hình WORM. **Governance** gỡ được bằng quyền bypass; **Compliance** không ai gỡ được tới khi hết hạn; **legal hold** không có thời hạn. Xoá thường vẫn thêm được delete marker.
- **Event notification** gửi tới SQS, SNS, Lambda hoặc EventBridge, lọc theo prefix và suffix. Đích phải cho phép `s3.amazonaws.com` gửi vào, nên dùng `aws:SourceArn`. Event là at-least-once, có `s3:TestEvent` lúc đặt cấu hình.
- **Multipart upload** bắt buộc với file trên 5 GB, nên dùng từ 100 MB; mỗi phần ít nhất 5 MB (trừ phần cuối), tối đa 10.000 phần. ETag có dạng `-N`. Lần tải dở vẫn tính tiền, nên luôn có lifecycle huỷ multipart dở dang. **Transfer Acceleration** và **byte-range fetch** giúp tải nhanh hơn.

#### Góc ôn thi SAA

| Đề nói | Nghĩ ngay tới |
|---|---|
| "Dữ liệu đọc nhiều trong 30 ngày đầu, sau đó hiếm khi đọc, giữ 7 năm" | **Lifecycle**: Standard → Standard-IA (30 ngày) → Glacier/Deep Archive, rồi expiration |
| "Chi phí versioning tăng vì phiên bản cũ" | Lifecycle **NoncurrentVersionExpiration** |
| "Chi phí S3 tăng dù không thấy object mới" | Multipart dở dang: lifecycle **AbortIncompleteMultipartUpload** |
| "Bản sao ở region khác để khôi phục sau thảm hoạ" | **CRR** (bật versioning cả hai bucket) |
| "Gom log của nhiều bucket cùng region về một bucket" / "chép dữ liệu production sang tài khoản test" | **SRR** |
| "Chép cả những object đã có trước khi bật replication" | **S3 Batch Replication** |
| "Replication phải xong trong 15 phút, có SLA" | **S3 Replication Time Control** |
| "Không ai, kể cả root, được xoá trong 7 năm" | **Object Lock chế độ Compliance** |
| "Chặn xoá, nhưng vài admin đặc biệt vẫn xoá được" | **Object Lock chế độ Governance** |
| "Giữ dữ liệu không thời hạn trong lúc điều tra" | **Legal hold** |
| "Chạy xử lý ngay khi có file mới tải lên S3" | **Event notification** sang Lambda, SQS hoặc SNS; lọc phức tạp hay nhiều đích thì **EventBridge** |
| "Tải file lớn hơn 5 GB" / "tải file lớn ổn định hơn qua mạng chập chờn" | **Multipart upload** |
| "Người dùng ở xa region tải file lên chậm" | **S3 Transfer Acceleration** |
| "Đọc song song nhiều phần của một object lớn" | **Byte-range fetch** |

#### Câu hỏi ôn tập

**Câu 1.** Một ứng dụng lưu ảnh người dùng trong S3. Ảnh được xem nhiều trong 30 ngày đầu, sau đó hiếm khi được xem nhưng khi cần phải hiện ngay. Sau 1 năm có thể xoá. Cách nào tối ưu chi phí nhất?

- A. Lưu ở S3 Standard, tự viết script mỗi đêm chuyển ảnh cũ.
- B. Lifecycle rule: chuyển sang Standard-IA sau 30 ngày, xoá sau 365 ngày.
- C. Lifecycle rule: chuyển sang Glacier Deep Archive sau 30 ngày, xoá sau 365 ngày.
- D. Lưu ở One Zone-IA ngay từ đầu.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Standard-IA cho lấy ngay với giá lưu rẻ hơn, và lifecycle làm tự động cả chuyển lẫn xoá. A tự làm việc mà lifecycle đã làm sẵn. C rẻ hơn khi lưu nhưng Deep Archive mất nhiều giờ mới lấy được, không đáp ứng "hiện ngay". D rẻ nhưng ảnh của 30 ngày đầu vẫn bị tính phí lấy dữ liệu mỗi lần xem, và dữ liệu chỉ ở một AZ.
</details>

**Câu 2.** Một công ty cần bản sao của mọi object mới trong bucket ở `ap-southeast-1` sang `ap-northeast-1` để khôi phục sau thảm hoạ. Bucket nguồn đã có hàng triệu object. Họ bật CRR nhưng bucket đích chỉ có các object mới. Họ cần làm gì để có đủ dữ liệu cũ?

- A. Tắt rồi bật lại replication rule.
- B. Dùng S3 Batch Replication để chép các object có sẵn.
- C. Bật S3 Replication Time Control.
- D. Bật Transfer Acceleration trên bucket đích.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Replication chỉ áp dụng cho object tạo sau khi có rule (lab mục 5: các file cũ không có ở Tokyo). Batch Replication chép bù các object có sẵn. A không thay đổi gì. C chỉ cam kết thời gian chép cho object mới. D tăng tốc tải lên từ client, không liên quan tới replication.
</details>

**Câu 3.** Theo quy định, hồ sơ giao dịch phải được giữ nguyên trong 7 năm, và không ai, kể cả tài khoản root, được xoá hay sửa trong thời gian đó. Cấu hình nào đáp ứng?

- A. Bật versioning và MFA Delete.
- B. Object Lock chế độ Governance, retention 7 năm.
- C. Object Lock chế độ Compliance, retention 7 năm.
- D. Bucket policy từ chối `s3:DeleteObject` với mọi principal.

<details markdown="1">
<summary>Đáp án</summary>

**C.** Compliance không cho ai gỡ hay rút ngắn thời hạn khoá, kể cả root (lab mục 7.3: cả bypass cũng bị từ chối). B có lối thoát qua quyền `s3:BypassGovernanceRetention` (lab mục 7.2). A vẫn cho người có MFA của root xoá. D có thể bị chính admin sửa hoặc xoá policy.
</details>

**Câu 4.** Mỗi khi người dùng tải một file `.jpg` vào prefix `uploads/`, hệ thống cần tạo ảnh thu nhỏ. Việc xử lý phải không mất ảnh nào kể cả khi worker tạm ngừng vài giờ để bảo trì. Thiết kế nào phù hợp nhất?

- A. Worker cứ 5 phút liệt kê bucket để tìm file mới.
- B. S3 event notification cho `s3:ObjectCreated:*`, lọc prefix `uploads/` và suffix `.jpg`, gửi vào một SQS queue; worker đọc từ queue.
- C. Bật replication sang một bucket khác và cho worker đọc bucket đó.
- D. S3 event notification gửi thẳng tới địa chỉ IP của worker.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Event notification báo ngay khi có file, bộ lọc prefix và suffix giới hạn đúng loại file, và SQS giữ message (tới 14 ngày) trong lúc worker dừng. A tốn request và chậm. C không giải quyết việc phát hiện file mới. D không phải là đích mà S3 hỗ trợ.
</details>

**Câu 5.** Hoá đơn S3 của một bucket tăng đều mỗi tháng, nhưng tổng dung lượng các object nhìn thấy (`aws s3 ls --summarize`) gần như không đổi. Bucket có versioning và nhận nhiều file video lớn tải lên từ ứng dụng di động. Hai nguyên nhân khả dĩ nhất là gì? (Chọn hai.)

- A. Các phiên bản cũ (noncurrent) tích luỹ khi file bị ghi đè hay xoá.
- B. Các lần multipart upload bị bỏ dở vẫn giữ các phần đã tải.
- C. Transfer Acceleration đang bật.
- D. Object Lock chế độ Governance.
- E. Block Public Access đang bật.

<details markdown="1">
<summary>Đáp án</summary>

**A và B.** `aws s3 ls` chỉ liệt kê phiên bản hiện tại của các object đã hoàn tất. Phiên bản cũ (Bài 23) và các phần của multipart dở dang (lab mục 8.3) đều không hiện ra nhưng vẫn tính tiền lưu trữ. Cách khắc phục: lifecycle `NoncurrentVersionExpiration` và `AbortIncompleteMultipartUpload`. C tính phí theo lượng dữ liệu truyền, không làm tăng dung lượng lưu. D và E không tạo thêm dữ liệu.
</details>

Ba bài về S3 dừng ở đây: bucket, object, storage class, versioning, bảo mật, presigned URL, lifecycle, replication và event. Bài sau dùng S3 vào một việc khác: **chứa frontend** của todo app. Ta sẽ đặt một trang web tĩnh trong bucket, phục vụ nó qua **CloudFront** với Origin Access Control để bucket vẫn đóng kín, và gắn domain riêng kèm HTTPS.
