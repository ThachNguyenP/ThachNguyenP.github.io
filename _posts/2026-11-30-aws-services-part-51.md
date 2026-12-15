---
layout: post
title:  "380. AWS cho backend developer (Bài 51: Khôi phục thảm hoạ: RTO, RPO, bốn chiến lược DR, AWS Backup, Vault Lock và các dịch vụ hybrid, migration)."
date:   2026-11-30 16:20:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, Disaster Recovery, AWS Backup, DynamoDB, Migration, Storage Gateway]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 51
---
Auto scaling (Bài 18), Multi-AZ và read replica (Bài 29) giúp todo app chịu được một máy hay một AZ hỏng. Nhưng có những sự cố các cơ chế đó không cứu được: một lệnh xoá nhầm, một bug ghi đè dữ liệu, ransomware mã hoá cả database, hay cả một Region gặp sự cố. Replica còn chép luôn lỗi đó sang bản sao trong vài mili giây. Để chống những sự cố này cần **backup** nằm ở chỗ khác và một kế hoạch **khôi phục thảm hoạ** (disaster recovery, DR) đã được thử.

Bài này bắt đầu bằng hai con số định nghĩa mọi kế hoạch DR, RTO và RPO, rồi bốn chiến lược DR mà đề SAA-C03 rất hay hỏi. Phần lab dùng **AWS Backup** để backup bảng DynamoDB và một EBS volume theo lịch, copy sang Tokyo, rồi giả lập một lần xoá nhầm để đo RPO, RTO thật của hai cách khôi phục. Cuối bài điểm qua các dịch vụ hybrid và migration: đưa dữ liệu, database, máy chủ từ on-premises lên AWS.

> **Trong bài này**
> - **Bạn sẽ làm được:** giải thích RTO, RPO và chọn chiến lược DR phù hợp; dựng AWS Backup bằng Terraform (vault, plan, selection theo tag, copy sang Region khác); khôi phục bảng DynamoDB từ backup và bằng PITR, so sánh dữ liệu mất và thời gian; khôi phục ở Region khác từ bản copy; dùng Vault Lock chống xoá backup; phân biệt Storage Gateway, DataSync, Transfer Family, DMS, MGN, DRS.
> - **Thời gian:** khoảng 90 phút, phần lớn là chờ backup job và copy job.
> - **Chi phí:** gần như 0. Bảng chỉ vài chục KB, volume 1 GiB; AWS Backup tính theo GB backup lưu mỗi tháng và GB copy giữa Region. Xoá vault ở cuối bài thì không còn khoản nào chạy tiếp.
> - **Cần có:** bảng `todos` của Bài 32 (stack `infra/dynamodb`; PITR bật từ Bài 33); Python với `boto3` để ghi dữ liệu thử.
> - **Đề thi SAA-C03:** rất hay ra: chọn chiến lược DR theo RTO, RPO và ngân sách; AWS Backup với copy sang Region, tài khoản khác; Vault Lock; DynamoDB PITR; Storage Gateway các loại; DataSync so với Transfer Family; DMS, SCT, MGN.

> **Thuật ngữ trong bài**
> - **Disaster recovery (DR)**: khả năng đưa hệ thống chạy lại sau một sự cố lớn (mất dữ liệu, mất Region), khác với high availability là tiếp tục chạy khi một thành phần hỏng.
> - **Backup vault**: kho chứa các bản backup của AWS Backup, có key mã hoá và access policy riêng.
> - **Recovery point**: một bản backup cụ thể trong vault, ví dụ bảng `todos` lúc 13:55.
> - **Backup plan**: chính sách backup: lịch, thời gian giữ, copy đi đâu.
> - **Restore job**: một lần khôi phục; luôn tạo tài nguyên **mới** (bảng mới, volume mới) chứ không ghi đè tài nguyên cũ.
> - **On-premises**: máy chủ, storage nằm trong trung tâm dữ liệu của công ty, ngoài AWS.

#### 1. RTO và RPO: hai con số quyết định mọi thứ

Trước khi chọn dịch vụ, hãy trả lời hai câu hỏi với người làm sản phẩm:

- **RTO (Recovery Time Objective)**: khi sự cố xảy ra, hệ thống được phép ngừng phục vụ **bao lâu**? Tính từ lúc sự cố tới lúc người dùng dùng lại được.
- **RPO (Recovery Point Objective)**: được phép mất dữ liệu của **bao lâu** trước sự cố? Nếu backup lúc 01:00 và sự cố lúc 13:00, khôi phục từ backup sẽ mất 12 giờ dữ liệu.

```text
         RPO (dữ liệu mất)            RTO (thời gian ngừng)
   ◄──────────────────────────►◄──────────────────────────────►
───●────────────────────────────✖───────────────────────────────●──── thời gian
   lần backup gần nhất          sự cố                     hệ thống chạy lại
```

Hai con số càng nhỏ thì càng tốn tiền: RPO vài giây cần chép dữ liệu liên tục sang nơi khác; RTO vài phút cần hạ tầng dự phòng chạy sẵn. Một todo app nội bộ có thể chấp nhận RTO 4 giờ, RPO 24 giờ; hệ thống thanh toán thì cần cả hai gần bằng 0. Vì vậy không có kiến trúc DR "đúng" chung cho mọi app; chỉ có kiến trúc phù hợp với RTO, RPO và ngân sách.

Một điểm hay bị bỏ qua: **sự cố không chỉ là Region sập**. Trong thực tế, dữ liệu mất vì lỗi người (xoá nhầm, migration sai), lỗi phần mềm ghi dữ liệu hỏng, hay ransomware nhiều hơn hẳn vì mất cả một Region. Multi-AZ (Bài 29) và replica (Bài 33) **chép luôn cả lỗi** sang bản sao chỉ sau vài mili giây; chỉ có backup và PITR đưa dữ liệu về được trạng thái trước lỗi.

#### 2. Bốn chiến lược khôi phục thảm hoạ

AWS chia DR cho sự cố cấp Region thành bốn mức, từ rẻ và chậm tới đắt và nhanh:

| Chiến lược | Region dự phòng có gì | RPO | RTO | Chi phí |
|---|---|---|---|---|
| **Backup and restore** | Chỉ có bản backup (copy từ Region chính) và code hạ tầng | Giờ (từ lần backup gần nhất) | Giờ (dựng lại hạ tầng, khôi phục dữ liệu) | Thấp nhất: chỉ trả tiền lưu backup |
| **Pilot light** | Dữ liệu được chép liên tục (database replica); app server chưa chạy hoặc tắt | Giây tới phút | Hàng chục phút (bật và scale app) | Thấp: trả tiền database replica |
| **Warm standby** | Toàn bộ hệ thống chạy sẵn nhưng ở quy mô nhỏ | Giây | Phút (scale lên, chuyển DNS) | Trung bình |
| **Multi-site active/active** | Hệ thống đầy đủ ở cả hai Region, cùng nhận traffic | Gần 0 | Gần 0 | Cao nhất: gấp đôi hạ tầng |

Các dịch vụ đã gặp trong series ghép vào bốn mức này như sau:

| Nhu cầu | Dịch vụ | Bài |
|---|---|---|
| Hạ tầng dựng lại được ở Region khác trong vài phút | Terraform, CloudFormation (biến `region`) | 48 |
| Backup tập trung, copy sang Region hoặc tài khoản khác | **AWS Backup** | bài này |
| Database chép sang Region khác | RDS cross-Region read replica, **Aurora Global Database** (RPO khoảng 1 giây, chuyển vai dưới 1 phút) | 29, 30 |
| Bảng NoSQL ghi được ở nhiều Region | **DynamoDB Global Tables** | 33 |
| Object chép sang Region khác | **S3 Cross-Region Replication** (RTC cam kết 15 phút) | 25 |
| Chuyển traffic khi Region chính hỏng | **Route 53 failover routing** với health check | 21 |
| Tăng tốc và chuyển vùng ở tầng mạng | **Global Accelerator** (IP anycast cố định, chuyển endpoint trong vài chục giây) | 26 |
| Máy chủ (EC2 hoặc on-premises) chép liên tục ở mức block | **AWS Elastic Disaster Recovery** (DRS): RPO giây, RTO phút | bài này |

Todo app của series hợp với **backup and restore**: Terraform dựng lại toàn bộ hạ tầng ở Tokyo, AWS Backup copy bảng DynamoDB sang Tokyo mỗi đêm. Phần lab dưới đây làm đúng việc đó và đo RTO, RPO thật.

#### 3. AWS Backup: một chỗ quản lý backup cho mọi dịch vụ

Mỗi dịch vụ có cách backup riêng: snapshot EBS, automated backup của RDS (Bài 29), backup on-demand và PITR của DynamoDB (Bài 33), versioning của S3 (Bài 24). Khi hệ thống có hàng chục bảng, database, volume ở nhiều tài khoản, việc nhớ bật đủ, giữ đúng số ngày và chứng minh với kiểm toán rằng "mọi database đều được backup mỗi đêm, giữ 35 ngày" trở nên khó. **AWS Backup** gom việc đó về một chỗ:

| Khái niệm | Nghĩa là gì |
|---|---|
| **Backup vault** | Nơi chứa recovery point, mã hoá bằng một KMS key, có access policy riêng (ví dụ cấm mọi người xoá recovery point) |
| **Recovery point** | Một bản backup cụ thể của một tài nguyên tại một thời điểm |
| **Backup plan** | Tập các rule: chạy khi nào, lưu vào vault nào, giữ bao lâu, có chuyển sang cold storage không, copy sang đâu |
| **Resource assignment** (selection) | Plan áp lên tài nguyên nào: theo ARN, hoặc theo **tag** (khuyên dùng: tài nguyên mới gắn tag là tự được backup) |
| **Copy job** | Chép recovery point sang vault ở Region khác hoặc tài khoản khác |
| **Restore job** | Tạo tài nguyên mới từ recovery point (không ghi đè lên tài nguyên đang có) |
| **Vault Lock** | Khoá vault theo kiểu WORM (ghi một lần, không sửa xoá được): không ai, kể cả root, xoá được recovery point trước hạn |
| **Restore testing** | Tự khôi phục định kỳ để chứng minh backup dùng được, đo thời gian khôi phục |
| **Backup Audit Manager** | Báo cáo tuân thủ: tài nguyên nào chưa có backup, plan nào giữ ít hơn quy định |

AWS Backup hỗ trợ EC2, EBS, RDS, Aurora, DynamoDB, EFS, FSx, S3, DocumentDB, Neptune, Redshift, Storage Gateway, VMware on-premises và nhiều loại khác. Với Organizations (Bài 50), **backup policy** áp một plan chung cho mọi tài khoản, và vault ở một tài khoản riêng chỉ để nhận bản copy giúp backup sống sót cả khi tài khoản chính bị chiếm quyền.

Với DynamoDB, AWS Backup có hai chế độ: chế độ cũ dùng lại backup có sẵn của DynamoDB, và chế độ **advanced features** cho phép copy sang Region hoặc tài khoản khác, chuyển sang cold storage, gắn tag cho recovery point. Tài khoản chưa từng tạo backup vault trước 21/11/2021 được bật sẵn advanced features; tài khoản lab còn bật cả backup incremental cho DynamoDB (`ResourceTypeOptInIncremental`), các lần backup sau chỉ lưu phần thay đổi. Kiểm tra bằng lệnh:

```text
$ aws backup describe-region-settings --query 'ResourceTypeManagementPreference'
{
    "DynamoDB": true,
    "EFS": true
}
```

#### 4. Dựng backup bằng Terraform

Stack mới `infra/backup` có hai vault (Singapore và Tokyo), một role cho AWS Backup, một plan và một selection theo tag. Bảng `todos` (stack `infra/dynamodb`, dựng lại cho bài này) được gắn thêm tag `Backup = "daily"`; để thấy plan làm việc với nhiều loại tài nguyên, stack còn tạo một volume EBS 1 GiB cũng mang tag đó.

Provider thứ hai trỏ tới Region dự phòng, giống cách Bài 26 dùng provider `us-east-1` cho chứng chỉ CloudFront:

```hcl
provider "aws" {
  alias   = "dr"
  region  = var.dr_region
  profile = var.aws_profile

  default_tags {
    tags = {
      Project   = "aws-lab"
      ManagedBy = "terraform"
    }
  }
}
```

`infra/backup/main.tf`:

```hcl
# Bài 51: AWS Backup cho todo app.
# Vault là "két" chứa recovery point (bản backup). Mỗi vault mã hoá bằng một KMS key;
# không chỉ định thì dùng AWS managed key aws/backup.
resource "aws_backup_vault" "main" {
  name          = "todo-vault"
  force_destroy = true # lab: cho phép terraform destroy xoá luôn recovery point bên trong
}

resource "aws_backup_vault" "dr" {
  provider      = aws.dr
  name          = "todo-vault-dr"
  force_destroy = true
}

# Role mà AWS Backup assume để chụp và khôi phục tài nguyên.
data "aws_iam_policy_document" "assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["backup.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "backup" {
  name               = "todo-backup"
  assume_role_policy = data.aws_iam_policy_document.assume.json
}

resource "aws_iam_role_policy_attachment" "backup" {
  role       = aws_iam_role.backup.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSBackupServiceRolePolicyForBackup"
}

resource "aws_iam_role_policy_attachment" "restore" {
  role       = aws_iam_role.backup.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSBackupServiceRolePolicyForRestores"
}

# Backup plan: chạy theo lịch, giữ retention_days ngày, rồi copy sang vault ở Region dự phòng.
resource "aws_backup_plan" "daily" {
  name = "todo-daily"

  rule {
    rule_name                    = "daily"
    target_vault_name            = aws_backup_vault.main.name
    schedule                     = var.schedule
    schedule_expression_timezone = "Asia/Ho_Chi_Minh"
    start_window                 = 60  # phút: job phải bắt đầu trong khoảng này sau giờ hẹn
    completion_window            = 180 # phút: quá thời gian này mà chưa xong thì job bị huỷ

    lifecycle {
      delete_after = var.retention_days
    }

    copy_action {
      destination_vault_arn = aws_backup_vault.dr.arn
      lifecycle {
        delete_after = var.retention_days
      }
    }

    recovery_point_tags = { Project = "aws-lab", CreatedBy = "todo-daily" }
  }
}

# Chọn tài nguyên theo tag: mọi tài nguyên có Backup=daily đều được backup,
# không cần sửa plan mỗi khi thêm bảng hay volume mới.
resource "aws_backup_selection" "tagged" {
  name         = "tag-backup-daily"
  plan_id      = aws_backup_plan.daily.id
  iam_role_arn = aws_iam_role.backup.arn

  selection_tag {
    type  = "STRINGEQUALS"
    key   = "Backup"
    value = "daily"
  }
}

# Một volume EBS nhỏ để thấy AWS Backup làm việc với nhiều loại tài nguyên.
resource "aws_ebs_volume" "data" {
  availability_zone = "${var.region}a"
  size              = 1
  type              = "gp3"
  encrypted         = true
  tags              = { Name = "todo-data", Backup = "daily" }
}
```

Các tham số của rule:

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| `schedule` | Lịch chạy, cú pháp cron của AWS (6 trường: phút, giờ, ngày, tháng, thứ, năm) | `cron(55 13 * * ? *)`, hẹn khoảng 25 phút sau khi apply để thấy plan tự chạy | Bình thường đặt ngoài giờ cao điểm, ví dụ 01:00; RPO 1 giờ thì chạy mỗi giờ |
| `schedule_expression_timezone` | Múi giờ của `schedule`; mặc định UTC | `Asia/Ho_Chi_Minh` để đọc lịch theo giờ Việt Nam | Theo múi giờ của đội vận hành |
| `start_window` | Job phải bắt đầu trong bao nhiêu phút sau giờ hẹn, quá thì bị huỷ | 60 phút (tối thiểu) | Tăng nếu nhiều job xếp hàng |
| `completion_window` | Job phải xong trong bao nhiêu phút kể từ giờ hẹn | 180 | Tăng cho volume, database lớn |
| `lifecycle.delete_after` | Xoá recovery point sau bao nhiêu ngày | 7 | Theo yêu cầu lưu trữ: 35 ngày, 1 năm, 7 năm cho dữ liệu tài chính |
| `lifecycle.cold_storage_after` | Chuyển sang cold storage (rẻ hơn, khôi phục chậm hơn) sau bao nhiêu ngày; phải giữ ở cold tối thiểu 90 ngày | Không dùng | Backup giữ lâu: EBS, EFS, DynamoDB (advanced), RDS... |
| `copy_action` | Copy recovery point sang vault khác (Region hoặc tài khoản khác), có lifecycle riêng | Vault `todo-vault-dr` ở Tokyo, giữ 7 ngày | Copy sang tài khoản riêng chỉ dùng để giữ backup, chống trường hợp tài khoản chính bị chiếm |
| `enable_continuous_backup` | Backup liên tục, khôi phục về một thời điểm (chỉ RDS, Aurora, S3, SAP HANA) | Không dùng | Database cần RPO vài phút qua AWS Backup |
| `recovery_point_tags` | Tag gắn vào recovery point | `Project`, `CreatedBy` | Theo quy ước tag của tổ chức |

Apply:

```text
$ terraform -chdir=infra/backup apply
...
Plan: 8 to add, 0 to change, 0 to destroy.
...
Apply complete! Resources: 8 added, 0 changed, 0 destroyed.
```

![Chi tiết rule daily của plan todo-daily trên console: cron(55 13 * * ? *) theo múi giờ Asia/Ho_Chi_Minh, bắt đầu trong 1 giờ, hoàn tất trong 3 giờ, giữ 7 ngày, vault todo-vault, tag CreatedBy và Project](/assets/images/post_380/console-01-backup-rule.jpg)

#### 5. Đo RPO và RTO bằng một lần xoá nhầm

Phần này dựng lại đúng tình huống hay gặp nhất: dữ liệu bị xoá do lỗi người, rồi so hai cách khôi phục. Bảng `todos` có 200 item mẫu (20 người dùng, mỗi người 10 todo), ghi bằng script `lab/dr-51/seed.py`.

##### 5.1. Backup thủ công

Ngoài lịch của plan, có thể chạy backup ngay (on-demand), ví dụ trước khi chạy một migration nguy hiểm. Lệnh `start-backup-job` cần vault, ARN tài nguyên và role; `--lifecycle` đặt thời gian giữ riêng cho bản này:

```bash
aws backup start-backup-job --backup-vault-name todo-vault \
  --resource-arn $TABLE_ARN --iam-role-arn $ROLE \
  --lifecycle DeleteAfterDays=1
```

```text
[13:30:47] Bắt đầu backup thủ công bảng todos (200 item)
BackupJobId: aa2bb097-6510-4037-ab5a-5920b6f022ba
{
    "State": "COMPLETED",
    "Created": "2026-12-15T13:30:48.325000+07:00",
    "Completed": "2026-12-15T13:34:49.516000+07:00",
    "Size": 0,
    "RecoveryPoint": "arn:aws:backup:ap-southeast-1:111122223333:recovery-point:5d7c702d-e063-3785-aea6-2b86d158243b",
    "Type": "DynamoDB"
}
[13:35:00] Backup xong
```

Backup một bảng 200 item mất khoảng 4 phút: phần lớn là thời gian AWS Backup xếp hàng và chuẩn bị, không phụ thuộc nhiều vào kích thước bảng. `Size: 0` vì bảng chỉ vài chục KB, nhỏ hơn đơn vị làm tròn.

##### 5.2. Sự cố

Sau khi backup xong, app vẫn chạy và có thêm dữ liệu mới: 30 todo của ba người dùng `late-00` tới `late-02`. Một phút sau, một script dọn dữ liệu chạy nhầm và xoá toàn bộ todo của `user-00` tới `user-09` (`lab/dr-51/oops.py`). Tôi ghi lại mốc thời gian ngay trước sự cố để dùng cho PITR:

```text
[13:35:08] Ghi thêm dữ liệu sau backup
đã ghi 30 item
[13:35:09] Bảng có 230 item
[13:36:09] Mốc trước sự cố (UTC): 2026-12-15T06:36:09Z
[13:36:11] Sự cố: chạy nhầm script xoá
đã xoá 100 item
[13:36:13] Bảng còn 130 item
```

##### 5.3. Khôi phục theo hai cách

Cả hai cách đều tạo **bảng mới**, không ghi đè lên bảng đang chạy. Đây là cách làm an toàn: kiểm tra bảng khôi phục xong mới quyết định chép dữ liệu về hay chuyển app sang bảng mới.

- **(A) Từ recovery point** của AWS Backup. Lệnh `start-restore-job` nhận metadata dạng key-value; với DynamoDB, chỉ cần `targetTableName` (xem các key bằng `get-recovery-point-restore-metadata`).
- **(B) PITR** của DynamoDB (Bài 33), về thời điểm 2 giây trước sự cố.

```bash
# (A)
aws backup start-restore-job --recovery-point-arn $RP --iam-role-arn $ROLE \
  --resource-type DynamoDB --metadata targetTableName=todos-from-backup
# (B)
aws dynamodb restore-table-to-point-in-time --source-table-name todos \
  --target-table-name todos-pitr --restore-date-time 2026-12-15T06:36:09Z
```

```text
[13:36:29] (A) Khôi phục từ recovery point của AWS Backup vào bảng todos-from-backup
RestoreJobId: 402b9d85-5df7-46e7-a032-099be33ccae3
[13:36:30] (B) Khôi phục point-in-time về 2026-12-15T06:36:09Z vào bảng todos-pitr
todos-pitr	CREATING
[13:39:25] (A) restore job: COMPLETED
[13:40:28] (B) bảng todos-pitr: ACTIVE
{
    "Status": "COMPLETED",
    "Created": "2026-12-15T13:36:30.092000+07:00",
    "Completed": "2026-12-15T13:39:22.204000+07:00",
    "Message": null
}
ACTIVE
[13:40:29] Đếm item:
  todos              130
  todos-from-backup  200
  todos-pitr         230
  late-* trong todos-from-backup: 0
  late-* trong todos-pitr:        30
```

Đọc kết quả theo RTO và RPO:

| | (A) Backup lúc 13:30 | (B) PITR |
|---|---|---|
| Dữ liệu khôi phục | 200 item: 100 item bị xoá đã về, nhưng **mất 30 item** ghi sau lần backup | 230 item: đủ |
| RPO thực tế | Khoảng 5 phút (từ lúc backup tới sự cố) | 2 giây (mốc tôi chọn); PITR cho phép chọn tới từng giây |
| Thời gian khôi phục | 2 phút 52 giây | Khoảng 4 phút |
| RPO nếu chỉ có plan hằng đêm | Tới 24 giờ | Không đổi |

Thời gian khôi phục ở đây chỉ là **một phần** của RTO. RTO thật còn gồm thời gian phát hiện sự cố, quyết định khôi phục về mốc nào, chép dữ liệu về hoặc trỏ app sang bảng mới, và bật lại những thứ bảng khôi phục không mang theo: theo tài liệu DynamoDB, bảng khôi phục không mang theo cài đặt TTL, Streams, PITR, auto scaling, tag, IAM policy và alarm CloudWatch, nên phải cấu hình lại (Terraform giúp việc này nhanh và không sót). Bảng khôi phục cũng có tên khác; muốn app dùng lại tên `todos` thì phải chép dữ liệu về bảng cũ, hoặc đổi cấu hình app.

Bài học: AWS Backup hằng đêm và PITR không thay thế nhau. PITR cho RPO vài giây nhưng chỉ giữ tối đa 35 ngày, nằm cùng tài khoản và cùng Region với bảng; AWS Backup giữ lâu hơn, copy được sang Region và tài khoản khác, và khoá được bằng Vault Lock.

#### 6. Vault Lock: backup không ai xoá được

Ransomware hiện đại thường tìm và xoá backup trước khi mã hoá dữ liệu, để nạn nhân không còn đường lui. Kẻ chiếm được quyền admin trong tài khoản có thể xoá mọi recovery point. **Vault Lock** chặn việc đó: khi vault bị khoá, không ai xoá được recovery point trước hạn, và mọi job có thời gian giữ nằm ngoài khoảng `[min, max]` đều bị từ chối.

Vault Lock có hai chế độ:

| Chế độ | Cách bật | Gỡ được không |
|---|---|---|
| **Governance** | Không đặt `ChangeableForDays` | Được, bởi người có quyền `backup:DeleteBackupVaultLockConfiguration` |
| **Compliance** | Đặt `ChangeableForDays` (tối thiểu 3 ngày): đó là thời gian "nguội" còn gỡ được | Hết thời gian nguội thì **không ai gỡ được**, kể cả root user và AWS; vault chỉ xoá được khi mọi recovery point đã hết hạn |

Compliance mode là lựa chọn đúng cho production, nhưng không thể thử trong lab vì nó không đảo ngược được. Tôi thử governance mode trên `todo-vault`, giữ tối thiểu 1 ngày, tối đa 35 ngày:

```text
$ aws backup put-backup-vault-lock-configuration --backup-vault-name todo-vault --min-retention-days 1 --max-retention-days 35
(không có output: thành công)

$ aws backup describe-backup-vault --backup-vault-name todo-vault --query '{Locked:Locked,Min:MinRetentionDays,Max:MaxRetentionDays,LockDate:LockDate,Points:NumberOfRecoveryPoints}'
{
    "Locked": true,
    "Min": 1,
    "Max": 35,
    "LockDate": null,
    "Points": 1
}

$ aws backup delete-recovery-point --backup-vault-name todo-vault --recovery-point-arn $RP

aws: [ERROR]: An error occurred (InvalidRequestException) when calling the DeleteRecoveryPoint operation: RecoveryPoint cannot be deleted or updated (Backup vault configured with Lock)
exit=254

$ aws backup start-backup-job ... --lifecycle DeleteAfterDays=60   # dài hơn max 35 ngày
3e38e7d0-9eb8-4897-919e-297e10bb7a5a
exit=0
{
    "State": "FAILED",
    "StatusMessage": "Backup job failed because the lifecycle is outside the valid range for backup vault.",
    "Created": "2026-12-15T13:40:53.971000+07:00",
    "Completed": "2026-12-15T13:40:54.841000+07:00"
}

$ aws backup delete-backup-vault-lock-configuration --backup-vault-name todo-vault
(thành công: lock chế độ governance gỡ được vì chưa có ChangeableForDays)
{
    "Locked": false
}
```

Ba điều thấy được:

- Recovery point của lần backup thủ công (giữ 1 ngày) không xoá được khi vault đang khoá.
- Job đặt giữ 60 ngày (vượt `max-retention-days`) vẫn được nhận, nhưng `FAILED` ngay sau một giây với lý do lifecycle nằm ngoài khoảng của vault. Lock vừa chống xoá sớm, vừa chống giữ quá lâu (quan trọng với quy định xoá dữ liệu cá nhân sau một thời hạn).
- `LockDate: null` cho biết đây là governance mode, nên gỡ được bằng `delete-backup-vault-lock-configuration`. Tôi gỡ ngay để `terraform destroy` xoá được vault ở cuối bài.

Ngoài Vault Lock, AWS Backup còn có **logically air-gapped vault**: vault luôn khoá ở compliance mode, tách biệt về mặt logic khỏi tài khoản của bạn, chia sẻ được sang tài khoản khác qua AWS RAM để khôi phục được cả khi tài khoản gốc bị chiếm hoàn toàn.

#### 7. Plan tự chạy và copy sang Tokyo

Mục 5 dùng backup thủ công để đo nhanh. Trong thực tế, backup đến từ **plan** chạy theo lịch. Để không phải chờ tới 1 giờ sáng, tôi tạm đặt lịch `cron(55 13 * * ? *)` (13:55 giờ Việt Nam, khoảng 25 phút sau khi apply) trong `terraform.tfvars`, rồi theo dõi job bằng một vòng lặp gọi `list-backup-jobs` và `list-copy-jobs` mỗi phút.

`list-backup-jobs` không lọc được theo plan, nên lọc theo thời điểm tạo rồi dùng `--query` trên trường `CreatedBy.BackupPlanId`:

```bash
aws backup list-backup-jobs --by-created-after 2026-12-15T06:00:00Z \
  --query "BackupJobs[?CreatedBy.BackupPlanId=='$PLAN'].[ResourceType,State,CreationDate,CompletionDate]" \
  --output text
aws backup list-copy-jobs --by-created-after 2026-12-15T06:00:00Z \
  --query 'CopyJobs[].[ResourceType,State,CreationDate,CompletionDate,DestinationBackupVaultArn]' \
  --output text
```

Diễn biến ghi lại được:

| Thời điểm | Sự kiện |
|---|---|
| 13:55 | Giờ hẹn. Cả hai job mang `CreationDate` 13:55, nhưng chưa có trong danh sách |
| 14:20 | Job DynamoDB xuất hiện, trạng thái `RUNNING` |
| 14:21 | Job EBS xuất hiện, `RUNNING` |
| 14:31 | Job EBS `COMPLETED` (snapshot 1 GiB) |
| 14:35 – 14:39 | Copy job EBS sang `todo-vault-dr` ở Tokyo, `COMPLETED` |
| 14:37 | Job DynamoDB `COMPLETED` |
| 14:40 – 14:44 | Copy job DynamoDB sang Tokyo, `COMPLETED` |

Hai điều cần biết khi thiết kế RPO dựa trên plan:

- **Giờ hẹn không phải giờ chạy.** Với `start_window = 60`, AWS Backup có thể bắt đầu job bất kỳ lúc nào trong một giờ sau giờ hẹn; ở lần này là khoảng 25 phút. Bảng chỉ vài chục KB nhưng job DynamoDB mất 42 phút từ giờ hẹn tới lúc xong. Nếu RPO yêu cầu 24 giờ, backup hằng ngày vẫn đủ; nếu yêu cầu 1 giờ, cần backup mỗi giờ hoặc dùng PITR.
- **Bản copy có sau bản gốc.** Copy job chỉ bắt đầu khi backup job xong, mất thêm khoảng 4 phút mỗi tài nguyên. Nếu cả Singapore gặp sự cố trước 14:44, Tokyo chỉ có bản copy của hôm trước: lượng dữ liệu mất ở Region DR có thể vượt 24 giờ thêm khoảng nửa giờ tới một giờ.

![Tab Copy jobs của AWS Backup: hai copy job của bảng todos và volume todo-data, cả hai Completed, message category Success](/assets/images/post_380/console-02-copy-jobs.jpg)

Trên Tokyo, vault `todo-vault-dr` giờ có hai recovery point: một của DynamoDB và một EBS snapshot, cả hai `COMPLETED`, sẽ tự xoá sau 7 ngày như bản gốc.

##### 7.1. Khôi phục ở Tokyo

Bản copy chỉ có giá trị nếu khôi phục được. Tôi khôi phục bảng `todos` ở Tokyo từ recovery point của DynamoDB trong `todo-vault-dr`, với cùng tên bảng như ở Singapore (Region khác nên không trùng):

```text
[14:55:44] Khôi phục bảng todos ở Tokyo từ bản copy trong todo-vault-dr
$ aws backup start-restore-job ... --metadata targetTableName=todos
InvalidParameterValueException) when calling the StartRestoreJob operation: Invalid restore metadata. Invalid restore metadata: missing encryption type when restore a copied recovery point
$ aws backup start-restore-job ... --metadata targetTableName=todos,encryptionType=Default
RestoreJobId: ff93e362-981c-4d85-9e84-b272916eb3bf
{
    "Status": "COMPLETED",
    "Created": "2026-12-15T14:55:46.011000+07:00",
    "Completed": "2026-12-15T14:58:32.435000+07:00",
    "Message": null
}
[14:58:41] Bảng todos ở Tokyo: 130 item; ở Singapore: 132 item
PITR của bảng khôi phục: DISABLED
```

Ba điều đáng chú ý:

- **Lần gọi đầu bị từ chối**: khôi phục một recovery point **được copy** từ Region khác bắt buộc khai báo `encryptionType` trong metadata (`Default` dùng key do AWS quản lý, `KMS` kèm `kmsMasterKeyArn` để dùng key của bạn). Lỗi này chỉ lộ ra khi thử khôi phục thật ở Region DR, đúng loại lỗi mà một kế hoạch DR chưa được thử sẽ gặp vào lúc tệ nhất.
- **Dữ liệu**: Tokyo có 130 item, Singapore có 132. Hai item chênh là hai todo tạo qua API lúc 14:25 (lab của Bài 52), sau khi backup job đã chạy. Đó chính là RPO của bản copy: mọi thứ ghi sau lần backup đều mất.
- **Bảng khôi phục không có PITR** (`DISABLED`), giống kết quả ở mục 5.3. Nếu chuyển hẳn sang Tokyo, việc đầu tiên sau khi khôi phục là bật lại PITR, TTL, auto scaling và tag (để plan backup ở Tokyo chọn được bảng).

Khôi phục mất 2 phút 46 giây. Cộng thời gian dựng lại app (Bài 52 sẽ đo: khoảng 11 phút với một script Terraform), chiến lược backup and restore cho todo app có thể đạt RTO dưới một giờ, với điều kiện quy trình đã được viết thành script và thử trước.

#### 8. Hybrid và migration: đưa dữ liệu và máy chủ lên AWS

Phần cuối của chủ đề độ tin cậy là những dịch vụ nối hệ thống đang chạy ở data center (on-premises) với AWS, hoặc chuyển hẳn chúng lên. Series không có hạ tầng on-premises để thử, nên mục này giải thích mỗi dịch vụ giải quyết bài toán gì; đề SAA hỏi nhiều về việc chọn đúng dịch vụ cho từng tình huống.

##### 8.1. Storage Gateway: on-premises dùng storage của AWS

**AWS Storage Gateway** là một máy ảo (hoặc thiết bị phần cứng) đặt trong data center, cho server on-premises dùng storage trên AWS qua giao thức quen thuộc, có cache cục bộ cho dữ liệu hay đọc:

| Loại | Server on-premises thấy | Dữ liệu nằm ở | Dùng khi |
|---|---|---|---|
| **S3 File Gateway** | File share NFS hoặc SMB | Object trong S3, mỗi file một object | Đưa file lên S3 để lưu lâu dài, phân tích, backup; app cũ chỉ biết ghi file |
| **Volume Gateway**, chế độ cached | Ổ đĩa iSCSI | S3 (dữ liệu chính), cache cục bộ cho phần hay đọc | Mở rộng dung lượng đĩa mà không mua thêm storage |
| **Volume Gateway**, chế độ stored | Ổ đĩa iSCSI | Ổ cục bộ (dữ liệu chính), snapshot EBS lên AWS | Cần truy cập độ trễ thấp toàn bộ dữ liệu, AWS chỉ làm nơi backup |
| **Tape Gateway** | Thư viện băng từ ảo (VTL) | S3, lưu trữ dài hạn ở S3 Glacier | Thay băng từ vật lý mà không sửa phần mềm backup |

Loại thứ năm, **FSx File Gateway** (cache cục bộ cho FSx for Windows File Server), đã ngừng nhận khách hàng mới từ 28/10/2024; AWS khuyên truy cập thẳng FSx for Windows File Server.

##### 8.2. Chuyển dữ liệu: DataSync, Transfer Family và thiết bị vật lý

| Dịch vụ | Làm gì |
|---|---|
| **AWS DataSync** | Chép và đồng bộ dữ liệu qua mạng: từ NFS, SMB, HDFS, object storage on-premises (hoặc cloud khác) sang S3, EFS, FSx, và giữa các dịch vụ AWS. Agent đặt on-premises, tự kiểm tra toàn vẹn, mã hoá, giới hạn băng thông, chạy theo lịch. Đề hay hỏi: "chuyển 50 TB file từ NAS lên S3 qua đường truyền sẵn có, tự động, có lịch" |
| **AWS Transfer Family** | Máy chủ SFTP, FTPS, FTP, AS2 được quản lý, ghi thẳng vào S3 hoặc EFS. Đối tác vẫn đẩy file qua SFTP như cũ, không phải sửa gì |
| **Snow Family** (Snowball Edge) | Thiết bị lưu trữ vật lý AWS gửi tới, chép dữ liệu vào rồi gửi trả. Từ 07/11/2025, Snowball Edge **không còn nhận khách hàng mới**; AWS khuyên dùng DataSync khi đường truyền đủ, **AWS Data Transfer Terminal** (mang ổ đĩa tới một địa điểm của AWS để tải lên) khi cần chuyển vật lý, và Outposts cho nhu cầu tính toán tại chỗ |
| **Direct Connect** | Kết nối mạng riêng từ data center tới AWS (Bài 11), dùng cho traffic hybrid thường xuyên |

Đề thi cũ hay có dạng "100 TB, đường truyền 100 Mbps, cần chuyển trong một tuần": tính ra 100 TB qua 100 Mbps mất khoảng 3 tháng, nên đáp án là chuyển vật lý (Snowball). Bạn vẫn có thể gặp đáp án Snowball trong đề; điều cần nắm là logic **tính thời gian truyền qua mạng rồi so với hạn chót**.

##### 8.3. Chuyển database và máy chủ

| Dịch vụ | Làm gì |
|---|---|
| **AWS DMS** (Database Migration Service) | Chuyển database sang AWS trong khi nguồn vẫn chạy: chép toàn bộ (full load) rồi chép tiếp thay đổi (CDC) cho tới lúc chuyển hẳn. Cùng loại (MySQL sang RDS MySQL) hoặc khác loại (Oracle sang Aurora PostgreSQL) |
| **DMS Schema Conversion** và **AWS SCT** (Schema Conversion Tool, bản cài trên máy) | Chuyển schema, stored procedure khi đổi loại database; chỉ cần khi nguồn và đích khác engine |
| **AWS Application Migration Service** (MGN) | Chuyển nguyên máy chủ (vật lý, VMware, Hyper-V, cloud khác) sang EC2 theo kiểu "lift and shift": agent chép liên tục ổ đĩa ở mức block, chạy thử, rồi chuyển hẳn với thời gian ngừng vài phút |
| **AWS Elastic Disaster Recovery** (DRS) | Cùng công nghệ chép block như MGN nhưng để dự phòng: máy chủ on-premises hoặc EC2 ở Region khác được chép liên tục, khi sự cố thì bật bản sao trên AWS trong vài phút |
| **AWS Transform** (từ 05/2025) | Lập kế hoạch và tự động hoá migration, hiện đại hoá ứng dụng có AI hỗ trợ. **Migration Hub** (theo dõi tiến độ migration) và Application Discovery Service ngừng nhận khách hàng mới từ 07/11/2025, AWS hướng sang AWS Transform |

Các chiến lược migration, hay gọi là **7R**, cũng có thể xuất hiện trong đề: retire (bỏ), retain (giữ lại), rehost (lift and shift, như MGN), relocate (chuyển nguyên VMware lên VMware Cloud on AWS), repurchase (đổi sang SaaS), replatform (đổi ít, ví dụ database tự quản lý sang RDS), refactor (viết lại theo kiểu cloud-native, như todo app chuyển sang Lambda và DynamoDB).

#### 9. Kiểm tra

**Mức 1, tự kiểm tra bằng script.** `lab/dr-51/check-51.sh` chỉ đọc, kiểm tra plan, selection và recovery point ở cả hai Region:

```text
$ bash lab/dr-51/check-51.sh
PASS plan todo-daily tồn tại
PASS rule giữ 7 ngày, có 1 copy action
PASS selection theo tag Backup=daily
PASS todo-vault có 3 recovery point COMPLETED
PASS todo-vault-dr (ap-northeast-1) có bản copy: DynamoDB EBS 
5 PASS, 0 FAIL
```

**Mức 2, tự làm lại.** Thêm một rule thứ hai vào plan: backup mỗi tháng, chuyển sang cold storage sau 30 ngày, giữ 1 năm (nhớ ràng buộc cold storage tối thiểu 90 ngày, nên `delete_after` phải lớn hơn `cold_storage_after` ít nhất 90). Khôi phục EBS snapshot trong `todo-vault-dr` thành một volume ở Tokyo.

**Mức 3, trả lời không cần console.** Todo app cần RTO 4 giờ, RPO 15 phút và chịu được mất cả Region; chọn chiến lược nào, dùng dịch vụ gì? Vì sao Multi-AZ không thay được backup? Bảng đã bật PITR, vì sao vẫn cần bản copy ở Region khác?

#### 10. Dọn tài nguyên

Plan `todo-daily` sẽ chạy mỗi ngày và giữ bản copy ở Tokyo nếu không xoá. Trước khi `destroy`, tôi đọc plan: chỉ có tài nguyên bị xoá, và hai vault có `force_destroy = true` nên Terraform xoá luôn recovery point bên trong.

```bash
# Bảng khôi phục ở Tokyo không do Terraform quản lý: xoá bằng tay
aws dynamodb delete-table --table-name todos --region ap-northeast-1

terraform -chdir=infra/backup plan -destroy -out=down.tfplan   # đọc: 8 to destroy
terraform -chdir=infra/backup apply down.tfplan
```

Tag `Backup = "daily"` trên bảng `todos` giữ lại cũng không sao: không còn selection nào đọc nó. Vault Lock đã gỡ ở mục 6; nếu còn khoá, `destroy` sẽ dừng ở bước xoá recovery point.

#### Tóm tắt

- RTO là thời gian được phép ngừng, RPO là lượng dữ liệu được phép mất, cả hai tính từ lúc sự cố. Hai con số càng nhỏ, kiến trúc càng đắt.
- Bốn chiến lược DR từ rẻ tới đắt: backup and restore (giờ), pilot light (dữ liệu chép sẵn, app tắt; chục phút), warm standby (hệ thống thu nhỏ chạy sẵn; phút), multi-site active/active (gần 0).
- Multi-AZ và replica chép cả lỗi người sang bản sao; chỉ backup và PITR đưa dữ liệu về trạng thái trước lỗi.
- AWS Backup quản lý tập trung: vault, plan (lịch, thời gian giữ, cold storage, copy), selection theo tag, restore job tạo tài nguyên mới. Copy sang Region khác là nền của chiến lược backup and restore.
- Trong lab, khôi phục từ backup mất khoảng 3 phút nhưng mất dữ liệu ghi sau lần backup; PITR mất khoảng 4 phút, đủ dữ liệu tới từng giây. Thời gian khôi phục chỉ là một phần của RTO.
- Plan chạy trong start window chứ không đúng giờ hẹn, và bản copy sang Region khác chỉ có sau khi backup xong; RPO thật ở Region DR dài hơn chu kỳ backup. Khôi phục bản copy ở Tokyo lần đầu thất bại vì thiếu `encryptionType`: chỉ thử thật mới biết.
- Vault Lock chống xoá và chống sửa thời gian giữ của recovery point; compliance mode không gỡ được kể cả bởi root.
- Hybrid và migration: Storage Gateway (S3 File, Volume, Tape), DataSync (chép qua mạng), Transfer Family (SFTP), DMS (database, có CDC), MGN (lift and shift máy chủ), DRS (DR cho máy chủ). Snowball Edge, Migration Hub và Application Discovery Service đã ngừng nhận khách hàng mới.

#### Góc ôn thi SAA

| Đề nói | Nghĩ ngay tới |
|---|---|
| Chi phí thấp nhất, chấp nhận RTO và RPO vài giờ | Backup and restore |
| Database chép sẵn sang Region khác, app chỉ bật khi có sự cố | Pilot light |
| Hệ thống thu nhỏ chạy sẵn ở Region khác, chuyển trong vài phút | Warm standby |
| RTO và RPO gần 0, traffic ở cả hai Region | Multi-site active/active (Route 53, Aurora Global Database, DynamoDB Global Tables) |
| Quản lý backup tập trung cho nhiều dịch vụ, nhiều tài khoản | AWS Backup (backup policy của Organizations) |
| Backup phải copy sang Region khác | Copy action trong backup plan |
| Backup không ai xoá được, kể cả root, đáp ứng WORM | AWS Backup Vault Lock, compliance mode |
| Khôi phục bảng DynamoDB về một giây cụ thể trong 35 ngày | DynamoDB PITR |
| Server on-premises cần file share NFS/SMB lưu vào S3 | S3 File Gateway |
| Thay băng từ vật lý cho phần mềm backup sẵn có | Tape Gateway |
| Chép hàng chục TB từ NAS lên S3 qua mạng, tự động, có lịch | DataSync |
| Đối tác gửi file qua SFTP, lưu vào S3 | Transfer Family |
| Chuyển database đang chạy sang AWS với thời gian ngừng tối thiểu | DMS (full load + CDC) |
| Đổi engine database (Oracle sang Aurora PostgreSQL) | DMS Schema Conversion hoặc SCT, rồi DMS |
| Chuyển nguyên máy chủ sang EC2, không sửa ứng dụng | Application Migration Service (MGN) |
| DR cho máy chủ on-premises với RPO giây, RTO phút | Elastic Disaster Recovery (DRS) |

#### Câu hỏi ôn tập

**1.** Một công ty chạy app trên EC2 và RDS ở một Region. Yêu cầu: RPO 1 giờ, RTO 24 giờ cho sự cố cấp Region, chi phí thấp nhất. Chọn chiến lược nào?

<details markdown="1"><summary>Đáp án</summary>
Backup and restore: AWS Backup chạy mỗi giờ cho EBS (hoặc AMI) và RDS, copy action sang Region dự phòng; hạ tầng mô tả bằng Terraform hoặc CloudFormation để dựng lại khi cần. RTO 24 giờ đủ để dựng lại và khôi phục, nên không cần trả tiền cho hạ tầng chạy sẵn như pilot light hay warm standby.
</details>

**2.** Một developer chạy nhầm lệnh xoá một nửa dữ liệu trong bảng DynamoDB 10 phút trước. Bảng là Global Table có replica ở hai Region khác. Làm sao lấy lại dữ liệu?

<details markdown="1"><summary>Đáp án</summary>
Replica không giúp được: lệnh xoá đã được chép sang mọi replica trong vài giây. Dùng PITR (nếu đã bật) để khôi phục bảng về thời điểm ngay trước lệnh xoá vào một bảng mới, kiểm tra, rồi chép các item bị mất về bảng gốc (hoặc chuyển app sang bảng mới và cấu hình lại TTL, Streams, auto scaling, tag, alarm). Nếu không bật PITR thì chỉ còn backup gần nhất, mất phần dữ liệu ghi sau lần backup đó.
</details>

**3.** Đội bảo mật yêu cầu: backup phải giữ đủ 1 năm và không ai, kể cả người có quyền root, được xoá sớm, kể cả khi tài khoản bị chiếm. Làm thế nào?

<details markdown="1"><summary>Đáp án</summary>
Dùng AWS Backup với Vault Lock ở **compliance mode** (`min-retention-days` 365, có `ChangeableForDays`); hết thời gian nguội thì lock không gỡ được. Thêm copy action sang vault ở một tài khoản riêng chỉ dùng để giữ backup (hoặc logically air-gapped vault), để bản copy sống sót cả khi tài khoản chính bị chiếm. Governance mode không đủ vì người có quyền vẫn gỡ được lock.
</details>

**4.** Công ty cần chuyển 200 TB dữ liệu file từ NAS on-premises lên S3. Đường truyền Internet 1 Gbps, còn trống phần lớn, hạn chót 6 tuần. Sau đó cần đồng bộ thay đổi hằng ngày trong 2 tháng chạy song song. Dùng gì?

<details markdown="1"><summary>Đáp án</summary>
Tính thời gian: 200 TB qua 1 Gbps (khoảng 80% hiệu suất) mất khoảng 23 ngày, kịp hạn 6 tuần. Dùng AWS DataSync: agent on-premises đọc NAS qua NFS/SMB, chép lên S3, tự kiểm tra toàn vẹn, giới hạn băng thông để không ảnh hưởng giờ làm việc, rồi chạy theo lịch hằng ngày để chỉ chép phần thay đổi. Chuyển vật lý chỉ cần khi thời gian truyền qua mạng vượt hạn chót.
</details>

**5.** Một database Oracle 5 TB on-premises cần chuyển sang Aurora PostgreSQL, thời gian ngừng tối đa 30 phút. Các bước là gì?

<details markdown="1"><summary>Đáp án</summary>
Đây là migration khác engine: (1) dùng DMS Schema Conversion (hoặc AWS SCT) chuyển schema, stored procedure sang PostgreSQL, sửa phần không tự chuyển được; (2) DMS chạy full load rồi CDC, liên tục chép thay đổi từ Oracle trong lúc app vẫn chạy trên Oracle; (3) khi độ trễ CDC gần 0, dừng ghi trên Oracle, chờ CDC chép nốt, chuyển app sang Aurora. Thời gian ngừng chỉ là bước 3, vài phút.
</details>

Bài 52 ghép mọi thứ của series lại: dựng toàn bộ todo app (mạng, ECS, DynamoDB, Cognito, S3 và CloudFront, WAF, backup) bằng một script Terraform, rồi soát kiến trúc theo sáu trụ cột của Well-Architected Framework.
