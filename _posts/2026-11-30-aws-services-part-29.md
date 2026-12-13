---
layout: post
title:  "252. AWS cho backend developer (Bài 29: RDS phần 2: Multi-AZ, read replica, sao lưu và khôi phục theo thời điểm, RDS Proxy)."
date:   2026-11-30 12:40:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, RDS, PostgreSQL, RDS Proxy, Terraform]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 29
---
Ở Bài 28, todo API đã chuyển dữ liệu sang một database PostgreSQL trên RDS, và mọi máy app cùng thấy một danh sách. Nhưng database đó chỉ có **một máy, ở một AZ**. Mục 7.5 của Bài 28 đã thấy hệ quả: chỉ một lần reboot là API trả 503 trong khoảng 10 giây. Nếu máy database hỏng hẳn, hay cả AZ gặp sự cố, API ngừng lâu hơn nhiều. Và nếu ai đó lỡ chạy `DELETE` không có `WHERE`, dữ liệu mất ngay lập tức.

Bài này làm database bền hơn theo bốn hướng, mỗi hướng ứng với một tính năng của RDS: **Multi-AZ** để có máy dự phòng ở AZ khác, **read replica** để chia tải đọc, **automated backup** cùng **point-in-time restore** để khôi phục dữ liệu về một thời điểm bất kỳ, và **RDS Proxy** để gom kết nối và làm failover êm hơn. Với từng tính năng, ta bật nó lên rồi đo xem nó thật sự làm được gì: failover mất bao lâu, replica chậm bao nhiêu, khôi phục mất bao lâu.

Trong lúc làm lab, tôi gặp hai chuyện không có trong kế hoạch: RDS không cho tạo read replica cho database PostgreSQL có mật khẩu do RDS quản lý, và một lần `terraform apply` không đọc kỹ plan đã xoá mất replica. Cả hai được giữ lại trong bài, vì đó là những chuyện bạn cũng sẽ gặp.

> **Trong bài này**
> - **Bạn sẽ làm được:** chuyển database sang Multi-AZ trên console và đo thời gian failover; chuyển mật khẩu master sang secret tự quản lý bằng tham số write-only của Terraform; tạo read replica, kiểm tra nó chỉ đọc và cho app đọc từ nó; xoá nhầm dữ liệu rồi khôi phục về thời điểm ngay trước đó; đặt RDS Proxy trước database và đo lại failover.
> - **Thời gian:** khoảng 2 giờ, phần lớn là chờ: chuyển Multi-AZ khoảng 8 phút, tạo replica khoảng 10 phút, khôi phục khoảng 10 phút, tạo proxy khoảng 12 phút.
> - **Chi phí:** database Multi-AZ `db.t4g.micro` 0,051 USD mỗi giờ (gấp đôi Single-AZ), read replica 0,025 USD, RDS Proxy 0,036 USD (0,018 USD mỗi vCPU của database), database khôi phục 0,025 USD trong lúc tồn tại. Cộng interface endpoint, ALB và hai máy app, cả lab khoảng 0,2 USD mỗi giờ.
> - **Cần có:** stack `infra/network`, `infra/asg`, `infra/web` và `infra/db` của Bài 28, cùng script `db-forward.sh` ở mục 5.2 của Bài 28.
> - **Đề thi SAA-C03:** thuộc D2 (khả năng phục hồi) và D3 (hiệu năng). Đây là một trong những phần đề hỏi nhiều nhất: Multi-AZ khác read replica, đồng bộ và bất đồng bộ, failover tự động và promote bằng tay, RPO/RTO của backup, khôi phục luôn tạo database mới, RDS Proxy cho Lambda và cho failover.

> **Thuật ngữ trong bài**
> - **Standby**: bản dự phòng của Multi-AZ, nằm ở AZ khác, nhận từng thay đổi **đồng bộ**, không phục vụ request nào cho tới khi failover.
> - **Failover**: chuyển vai trò máy chính sang standby. RDS tự làm khi máy chính hỏng, hoặc khi bạn yêu cầu bằng `reboot --force-failover`.
> - **Read replica**: bản sao nhận thay đổi **bất đồng bộ**, chỉ đọc, có endpoint riêng.
> - **Replica lag**: độ trễ giữa lúc dữ liệu được ghi ở máy chính và lúc nó xuất hiện ở replica.
> - **Promote**: biến một read replica thành database độc lập, ghi được.
> - **Point-in-time restore (PITR)**: tạo một database **mới** từ bản sao lưu, với dữ liệu đúng như ở một thời điểm bạn chọn.
> - **RPO** (Recovery Point Objective): lượng dữ liệu tối đa chấp nhận mất, tính bằng thời gian. **RTO** (Recovery Time Objective): thời gian tối đa chấp nhận để hệ thống chạy lại.
> - **Connection pooling**: giữ sẵn một số kết nối tới database và cho nhiều client dùng chung, thay vì mỗi client mở kết nối riêng.


#### 1. Bốn câu hỏi về độ bền của database

Database của Bài 28 đang là một instance duy nhất, trong một AZ. Trước khi bật thêm tính năng nào, nên tự hỏi bốn câu, vì mỗi tính năng của bài này trả lời đúng một câu:

| Câu hỏi | Tính năng | Ghi chú |
|---|---|---|
| Máy database hoặc cả AZ hỏng thì sao? | **Multi-AZ** | Một bản dự phòng ở AZ khác, nhận từng thay đổi **đồng bộ**. Không dùng để đọc |
| Database quá tải vì câu đọc thì sao? | **Read replica** | Bản sao nhận thay đổi **bất đồng bộ**, dùng để đọc. Có thể nằm ở region khác |
| Lỡ xoá nhầm dữ liệu lúc 10 giờ 05 thì sao? | **Automated backup** và **point-in-time restore** | Khôi phục ra một instance **mới** ở thời điểm bất kỳ trong khoảng giữ lại |
| Hàng trăm máy app mở hàng nghìn kết nối thì sao? | **RDS Proxy** | Gom kết nối, và giữ kết nối của app khi database failover |

Điểm hay nhầm nhất, và đề thi khai thác rất nhiều, là **Multi-AZ không phải read replica**. Bản dự phòng của Multi-AZ (dạng *Multi-AZ DB instance*) không nhận câu đọc nào; nó chỉ chờ để thay chỗ. Muốn tách tải đọc thì cần read replica. Ngược lại, read replica nhận thay đổi bất đồng bộ nên có thể chậm hơn vài giây, và không tự thay chỗ khi máy chính hỏng; bạn phải tự **promote** nó.

##### 1.1. Hai dạng Multi-AZ

RDS có hai dạng Multi-AZ, và tên của chúng rất dễ lẫn. Form tạo database ở Bài 28 (mục 3.3) đã cho thấy cả hai, cùng lựa chọn Single-AZ:

| | Multi-AZ DB instance | Multi-AZ DB cluster |
|---|---|---|
| Số máy | 1 máy chính, 1 standby ở AZ khác | 1 writer, 2 reader ở 3 AZ |
| Cách chép dữ liệu | Đồng bộ, ở tầng lưu trữ | Đồng bộ một phần (chờ ít nhất một reader xác nhận), dùng replication của engine |
| Standby đọc được không | **Không** | **Có**, qua reader endpoint |
| Thời gian failover | AWS nói thường 60 tới 120 giây (mục 2.4 đo thực tế) | Thường dưới 35 giây |
| Engine | Mọi engine của RDS | Chỉ PostgreSQL và MySQL, một số instance class |
| Cần | Subnet group ở ít nhất 2 AZ | Subnet group ở **3 AZ** |

VPC của series chỉ có hai AZ, nên bài này dùng dạng **Multi-AZ DB instance**. Đây cũng là dạng phổ biến nhất và là dạng đề thi nói tới khi chỉ ghi "Multi-AZ".

Trong cả hai dạng, app vẫn dùng **một endpoint**. Khi failover, RDS đổi bản ghi DNS của endpoint sang IP của máy mới. Vì vậy app nào giữ kết nối lâu, hay cache DNS quá lâu, sẽ thấy lỗi lâu hơn thời gian failover thật. Todo API mở kết nối mới cho mỗi request (Bài 28, mục 7.1), nên nó tự theo được endpoint.

#### 2. Multi-AZ: một máy dự phòng ở AZ khác

Phần này chuyển `todo-db-tf` từ Single-AZ sang Multi-AZ, rồi cố tình gây failover để xem API bị ảnh hưởng bao lâu. Database đang chạy và đang có dữ liệu, nên đây cũng là dịp xem việc chuyển đổi có làm gián đoạn app không.

##### 2.1. Bật Multi-AZ trên console

Vào **Databases**, chọn `todo-db-tf`, bấm **Modify**. Mục **Availability & durability** có hai lựa chọn; chọn **Create a standby instance**:

![Availability & durability, Multi-AZ deployment: Create a standby instance (recommended for production usage) đang chọn, Do not create a standby instance]({{ site.baseurl }}/assets/images/post_252/console-01-modify-multiaz.jpg)

Bấm **Continue** ở cuối trang. Trang tóm tắt liệt kê những gì sẽ đổi, và hỏi **khi nào** áp dụng:

![Summary of modifications: Multi-AZ deployment từ No thành Yes. Schedule modifications: Apply during the next scheduled maintenance window hoặc Apply immediately (đang chọn). Cảnh báo Potential performance impact when converting to Multi-AZ]({{ site.baseurl }}/assets/images/post_252/console-02-modify-schedule.jpg)

**Apply during the next scheduled maintenance window** là lựa chọn mặc định: thay đổi chờ tới khung bảo trì hằng tuần. **Apply immediately** áp ngay. Cảnh báo màu vàng đáng đọc: trong lúc chuyển đổi, RDS chụp một snapshot của ổ và dựng standby từ snapshot đó, nên database có thể chậm hơn đáng kể. AWS gợi ý một cách tránh cho production: tạo read replica, chuyển replica sang Multi-AZ, rồi promote replica. Với lab, tôi chọn **Apply immediately** rồi bấm **Modify DB instance**.

Trong lúc chuyển đổi, tôi chạy một script gọi API mỗi giây và chỉ in ra khi mã trả về thay đổi (script này dùng lại ở các mục sau):

```bash
#!/bin/bash
# watch-api.sh: gọi API mỗi giây, in một dòng mỗi khi mã trả về thay đổi.
# Dùng: DOMAIN=example.com bash watch-api.sh [số giây]
D=${DOMAIN:?}; DUR=${1:-600}; S=$(date +%s); last=""; ok=0; bad=0
while [ $(( $(date +%s)-S )) -lt $DUR ]; do
  c=$(curl -s -o /dev/null -w "%{http_code}" --max-time 5 https://todo.$D/api/todos)
  [ "$c" = 200 ] && ok=$((ok+1)) || bad=$((bad+1))
  [ "$c" != "$last" ] && echo "$(date +%T) $c"; last=$c; sleep 1
done
echo "200: $ok, lỗi: $bad"
```

Script chỉ in đúng một dòng `13:08:28 200` trong suốt hơn mười phút: API không lỗi lần nào. Sự kiện của database cho biết việc chuyển đổi mất 7 phút 40 giây:

```bash
aws rds describe-events --source-type db-instance --source-identifier todo-db-tf --duration 30 \
  --query "Events[].[Date,Message]" --output text
```

```
2026-12-13T06:08:34.667000+00:00	Applying modification to convert to a Multi-AZ DB Instance
2026-12-13T06:16:14.023000+00:00	Finished applying modification to convert to a Multi-AZ DB Instance
```

##### 2.2. Terraform: đưa code về khớp với thực tế

Stack `infra/db` đã có biến `multi_az` từ Bài 28, mặc định `false`. Database giờ đã là Multi-AZ, nên nếu chạy `terraform apply` ngay, Terraform sẽ chuyển nó **về** Single-AZ. Đây là lý do mọi thay đổi làm trên console phải được đưa vào code ngay sau đó. Tôi tạo file `infra/db/terraform.tfvars`:

```hcl
multi_az = true
```

Lần `terraform plan` sau đó không đề xuất thay đổi nào cho database: code và thực tế đã khớp nhau. Nếu bạn làm bằng Terraform từ đầu, chỉ cần đặt biến này rồi `apply`; RDS làm đúng việc chuyển đổi như trên.

##### 2.3. Standby nằm ở đâu

```bash
aws rds describe-db-instances --db-instance-identifier todo-db-tf \
  --query "DBInstances[0].[DBInstanceStatus,MultiAZ,AvailabilityZone,SecondaryAvailabilityZone]" --output text
```

```
available	True	ap-southeast-1a	None
```

`MultiAZ` là `True`, nhưng `SecondaryAvailabilityZone` vẫn là `None` ngay sau khi chuyển đổi xong; trường này được cập nhật muộn hơn. Mục 2.4 sẽ thấy nó có giá trị. Standby không có endpoint riêng và không nhận kết nối nào, nên bạn không thể vào đó để đọc dữ liệu; đây là điểm khác cơ bản với read replica ở mục 3.

##### 2.4. Failover: đo thời gian API bị ảnh hưởng

Chờ máy chính hỏng thật thì lâu, nên ta yêu cầu RDS failover bằng tay: `reboot-db-instance --force-failover` khởi động lại database **bằng cách** chuyển sang standby. Trước đó, tra IP của endpoint, và chạy `watch-api.sh` ở một terminal khác:

```bash
dig +short todo-db-tf.cx5xaf1mibdu.ap-southeast-1.rds.amazonaws.com
aws rds reboot-db-instance --db-instance-identifier todo-db-tf --force-failover --query "DBInstance.DBInstanceStatus"
```

```
10.0.10.182
"rebooting"
```

Lệnh được gửi lúc 13:18:22. Kết quả của `watch-api.sh`:

```
13:18:17 200
13:18:37 503
13:18:49 200
200: 239, lỗi: 10
```

API trả 503 trong khoảng 12 giây, 10 request lỗi trong gần 250 request, rồi tự trở lại bình thường mà không cần đụng tới app. Sau failover, endpoint trỏ sang IP khác, nằm trong subnet của AZ còn lại:

```bash
dig +short todo-db-tf.cx5xaf1mibdu.ap-southeast-1.rds.amazonaws.com
aws rds describe-db-instances --db-instance-identifier todo-db-tf \
  --query "DBInstances[0].[AvailabilityZone,SecondaryAvailabilityZone]" --output text
```

```
10.0.11.244
ap-southeast-1b	ap-southeast-1a
```

Máy chính giờ ở `1b`, standby ở `1a`: hai máy đổi vai cho nhau. Đây chính là cơ chế đã nói ở mục 1.1: tên endpoint giữ nguyên, bản ghi DNS đổi sang IP của máy mới. Các sự kiện của RDS:

```
2026-12-13T06:18:33.939000+00:00	Multi-AZ instance failover started.
2026-12-13T06:18:51.870000+00:00	DB instance restarted
2026-12-13T06:19:08.465000+00:00	Multi-AZ instance failover completed
2026-12-13T06:19:08.465000+00:00	The user requested a failover of the DB instance.
```

Theo RDS, từ lúc bắt đầu tới lúc xong là 35 giây, nhưng app chỉ thấy lỗi khoảng 12 giây, vì database nhận kết nối trở lại trước khi RDS ghi sự kiện cuối. Con số này ngắn hơn nhiều so với mức 60 tới 120 giây trong tài liệu của AWS, vì database của lab rất nhỏ và gần như không có giao dịch nào đang dở; database thật, đang bận, sẽ mất lâu hơn. So với Bài 28, thời gian lỗi không ngắn hơn một lần reboot Single-AZ (khoảng 10 giây), nhưng khác ở điểm quan trọng: nếu máy chính **hỏng hẳn** hoặc cả AZ gặp sự cố, Single-AZ ngừng cho tới khi AWS dựng lại máy, còn Multi-AZ chỉ ngừng chừng ấy giây.

Sau failover, trang chi tiết của database trên console hiện thông báo **Storage initialization in progress**: ổ của máy chính mới đang được nạp dữ liệu, nên vài truy vấn đầu tiên có thể chậm hơn bình thường. Bạn sẽ thấy thông báo này ở góc dưới của hình trong mục 3.1.

#### 3. Read replica: một bản sao để đọc

Standby của Multi-AZ không đọc được. Khi database bận vì quá nhiều câu đọc (báo cáo, trang danh sách, tìm kiếm), cách chia tải là thêm một hay nhiều **read replica**: các bản sao nhận thay đổi từ máy chính một cách bất đồng bộ, và app gửi câu đọc tới đó. Phần này tạo một replica, kiểm tra nó, và cho todo API đọc từ nó.

##### 3.1. Console từ chối tạo replica

Trên trang chi tiết của `todo-db-tf`, menu **Actions** có **Create read replica**:

![Menu Actions của todo-db-tf: Stop temporarily, Reboot, Delete, Set up EC2 connection, Set up Lambda connection, Migrate data to this database, Create read replica, Create Aurora read replica, Create blue/green deployment, Promote (mờ), Convert to Multi-AZ deployment (mờ), Take snapshot, Restore to point in time, Migrate snapshot, Create ElastiCache cluster. Bên dưới có thông báo Storage initialization in progress]({{ site.baseurl }}/assets/images/post_252/console-03-actions-menu.jpg)

Bấm vào, console hiện ngay một hộp thoại:

![You can't create read replica to this DB instance: Secrets Manager doesn't support create read replica feature. To create read replica to this DB instance, you need first to modify this DB instance to turn off the Secrets Manager integration]({{ site.baseurl }}/assets/images/post_252/console-04-replica-blocked.jpg)

Database của Bài 28 dùng **Managed in AWS Secrets Manager** cho mật khẩu master. Tôi thử tạo replica bằng Terraform để xem đây là giới hạn của console hay của RDS:

```
Error: creating RDS DB Instance (read replica) (todo-db-tf-replica): operation error RDS: CreateDBInstanceReadReplica,
https response error StatusCode: 400, RequestID: 38a8409e-92ef-4ebf-9345-d403c7e09873, api error InvalidParameterValue:
Creating read replicas for source instance with engine postgres where ManageMasterUserPassword is enabled is not supported.
```

API cũng từ chối: với PostgreSQL, database có mật khẩu do RDS quản lý **không** tạo được read replica. Muốn có replica, phải tắt tính năng đó và tự quản lý secret.

##### 3.2. Chuyển sang secret tự quản lý, không để mật khẩu vào state

Tắt "Managed in AWS Secrets Manager" nghĩa là ta phải tự đặt mật khẩu cho master user và tự cất nó. Cách dễ nhất trong Terraform là dùng resource `random_password` và tham số `password`, nhưng cả hai đều lưu mật khẩu dạng chữ thường trong file state. Terraform từ bản 1.11 có hai công cụ tránh được điều này: **ephemeral resource**, chỉ tồn tại trong lúc chạy và không ghi vào state, và **tham số write-only** (tên kết thúc bằng `_wo`), được gửi lên AWS nhưng không được lưu lại. File `infra/db/secret.tf` mới:

```hcl
# Bài 29: RDS for PostgreSQL không cho tạo read replica khi mật khẩu master do RDS quản lý
# (manage_master_user_password). Vì vậy ta tự tạo secret, và đưa mật khẩu vào cả secret
# lẫn database bằng tham số write-only: mật khẩu không bao giờ nằm trong Terraform state.
ephemeral "random_password" "db_master" {
  length           = 32
  override_special = "!#$%^&*()-_=+[]{}<>:?" # RDS không nhận / @ " và dấu cách
}

resource "aws_secretsmanager_secret" "db_master" {
  name                    = "todo-db-tf-master"
  description             = "Master user of todo-db-tf"
  recovery_window_in_days = 0 # lab: xoá ngay khi destroy
}

resource "aws_secretsmanager_secret_version" "db_master" {
  secret_id = aws_secretsmanager_secret.db_master.id
  # Cùng định dạng JSON với secret do RDS tạo, nên app không phải đổi code
  secret_string_wo = jsonencode({
    username = "todo_admin"
    password = ephemeral.random_password.db_master.result
  })
  # Tăng số này để đặt mật khẩu mới (cho cả secret và database)
  secret_string_wo_version = var.db_password_version
}
```

Trong `main.tf`, `manage_master_user_password = true` được thay bằng hai dòng write-only:

```hcl
  password_wo         = ephemeral.random_password.db_master.result
  password_wo_version = var.db_password_version
```

Vì Terraform không lưu mật khẩu, nó không thể so sánh để biết mật khẩu đã đổi chưa. Biến `db_password_version` (mặc định 1, khai báo trong `variables.tf`) làm việc đó: Terraform chỉ gửi mật khẩu mới khi số này tăng lên. Output `secret_arn` đổi sang ARN của secret mới:

```hcl
output "secret_arn" { value = aws_secretsmanager_secret.db_master.arn }
```

Secret mới có cùng định dạng JSON (`username`, `password`) với secret RDS tạo, nên code của app không phải đổi; chỉ cần đưa ARN mới vào stack `infra/asg` để cập nhật IAM policy và user data. Đổi lại, ta mất tính năng tự đổi mật khẩu 7 ngày một lần; Bài 34 sẽ thêm lại bằng Lambda rotation của Secrets Manager.

`terraform plan` cho thấy đúng ba thay đổi, và không có mật khẩu nào trong output:

```
  # aws_db_instance.todo will be updated in-place
      - manage_master_user_password           = true -> null
      + password_wo_version                   = 1
  # aws_secretsmanager_secret.db_master will be created
  # aws_secretsmanager_secret_version.db_master will be created
Plan: 2 to add, 1 to change, 0 to destroy.
```

Tôi `apply` stack `infra/db` (mất 1 phút 32 giây), rồi ngay sau đó cập nhật `db_secret_arn` trong `infra/asg/terraform.tfvars` và `apply` stack `infra/asg`, kích hoạt instance refresh. Secret cũ do RDS quản lý bị xoá ngay khi tính năng được tắt:

```bash
aws rds describe-db-instances --db-instance-identifier todo-db-tf --query "DBInstances[0].MasterUserSecret"
aws secretsmanager list-secrets --query "SecretList[].[Name,OwningService,DeletedDate]" --output text
```

```
null
todo-db-tf-master	None	None
```

Kết quả của `watch-api.sh` chạy song song cho thấy thứ tự làm như trên là **sai**:

```
13:25:34 200
13:25:40 503
13:28:34 200
13:28:36 503
13:28:43 200
13:28:44 503
13:28:47 200
13:28:49 503
13:28:51 200
13:28:56 503
13:28:59 200
13:29:01 503
13:29:05 200
13:29:07 503
13:29:11 200
13:29:16 503
13:29:20 200
13:29:25 503
13:29:29 200
200: 582, lỗi: 167
```

API lỗi liên tục gần 3 phút, rồi chập chờn thêm một phút. Lý do: ngay khi database được sửa, secret cũ bị xoá và mật khẩu đổi. Các máy app cũ bị từ chối đăng nhập, đọc lại secret theo đúng logic ở Bài 28, nhưng secret đó không còn nữa. Phải đợi instance refresh thay máy mới (đọc secret mới) thì lỗi mới hết, và trong lúc refresh, ALB còn chia request cho cả máy cũ lẫn máy mới. Với production, thứ tự đúng là: tạo secret mới chứa **đúng mật khẩu hiện tại** trước, deploy app đọc secret mới, kiểm tra xong, rồi mới tắt tính năng cũ và đổi mật khẩu.

##### 3.3. Tạo replica bằng Terraform

File `infra/db/replica.tf`:

```hcl
# Bài 29: read replica. Nhận thay đổi từ todo-db-tf một cách bất đồng bộ, chỉ đọc.
resource "aws_db_instance" "replica" {
  count               = var.read_replica ? 1 : 0
  identifier          = "todo-db-tf-replica"
  replicate_source_db = aws_db_instance.todo.identifier # replica cùng region: dùng identifier
  instance_class      = var.instance_class

  # Không khai báo engine, dung lượng, tên database, mật khẩu, subnet group:
  # replica lấy theo database nguồn.
  vpc_security_group_ids = [aws_security_group.db.id]
  parameter_group_name   = aws_db_parameter_group.todo.name
  publicly_accessible    = false
  multi_az               = false
  max_allocated_storage  = 100
  # Replica luôn mã hoá giống nguồn. Phải khai báo rõ: để trống thì Terraform thấy
  # khác với thực tế (true) và đòi tạo lại replica.
  storage_encrypted = true

  backup_retention_period = 0 # replica không cần sao lưu riêng
  skip_final_snapshot     = true
  apply_immediately       = true
}
```

`replicate_source_db` là chỗ biến một `aws_db_instance` thành replica. Replica lấy engine, phiên bản, dung lượng, tên database và tài khoản từ nguồn, nên không khai báo lại. Replica không cần sao lưu riêng (`backup_retention_period = 0`) vì dữ liệu gốc đã được sao lưu ở nguồn. Ngược lại, **nguồn** bắt buộc phải bật automated backup thì mới tạo được replica; đặt `backup_retention_period = 0` ở nguồn là không có replica.

Dòng `storage_encrypted = true` có câu chuyện riêng ở mục 3.6. Đặt `read_replica = true` trong `terraform.tfvars` rồi `apply`:

```
aws_db_instance.replica[0]: Creation complete after 10m1s [id=db-HRKUKKNPGDVP7P33ALZ2AFZ36Q]
```

```bash
aws rds describe-db-instances --query "DBInstances[].[DBInstanceIdentifier,AvailabilityZone,MultiAZ,
  ReadReplicaSourceDBInstanceIdentifier,join(\`,\`,ReadReplicaDBInstanceIdentifiers)]" --output table
```

```
----------------------------------------------------------------------------------------
|                                  DescribeDBInstances                                 |
+---------------------+------------------+--------+-------------+----------------------+
|  todo-db-tf         |  ap-southeast-1b |  True  |  None       |  todo-db-tf-replica  |
|  todo-db-tf-replica |  ap-southeast-1b |  False |  todo-db-tf |                      |
+---------------------+------------------+--------+-------------+----------------------+
```

Hai cột cuối cho biết quan hệ hai chiều: `todo-db-tf` có một replica, và `todo-db-tf-replica` lấy dữ liệu từ `todo-db-tf`. Replica không phải Multi-AZ; nếu cần, replica cũng bật Multi-AZ được. Console hiện quan hệ này dưới dạng cây:

![Related: todo-db-tf (Available, Primary, PostgreSQL), bên dưới là todo-db-tf-replica (Available, Replica, PostgreSQL)]({{ site.baseurl }}/assets/images/post_252/console-05-primary-replica.jpg)

##### 3.4. Replica chỉ đọc, và chậm bao nhiêu

Mở hai đường chuyển cổng bằng script của Bài 28: cổng 15433 tới máy chính, cổng 15434 tới replica (`bash db-forward.sh todo-db-tf 15433` và `bash db-forward.sh todo-db-tf-replica 15434`, mỗi lệnh ở một terminal). `$PRIMARY` và `$REPLICA` là hai chuỗi kết nối tương ứng, mật khẩu vẫn đọc vào `PGPASSWORD` như Bài 28, giờ từ secret mới.

```
$ psql "$REPLICA" -c "select pg_is_in_recovery();" -c "select count(*) from todos;"
 pg_is_in_recovery 
-------------------
 t
(1 row)

 count 
-------
     5
(1 row)

$ psql "$REPLICA" -c "insert into todos (title, created_at) values ('ghi vào replica', 0);"
ERROR:  cannot execute INSERT in a read-only transaction
# ghi vào primary rồi đọc ngay từ replica
$ psql "$PRIMARY" -c "insert into todos (title, created_at) values ('test lag', extract(epoch from now())::bigint) returning id;" && psql "$REPLICA" -c "select id, title from todos where title = 'test lag';"
 id 
----
  6
(1 row)

INSERT 0 1
 id |  title   
----+----------
  6 | test lag
(1 row)

$ psql "$REPLICA" -c "select now() - pg_last_xact_replay_timestamp() as replay_lag;"
   replay_lag    
-----------------
 00:00:01.060347
(1 row)

$ psql "$PRIMARY" -c "delete from todos where title = 'test lag';"
DELETE 1
```

`pg_is_in_recovery()` trả `t` trên replica: với PostgreSQL, một replica là một server đang ở chế độ "phục hồi" liên tục, áp từng thay đổi nhận từ máy chính. Ghi vào replica bị từ chối. Dòng ghi vào máy chính xuất hiện ở replica ngay ở câu truy vấn kế tiếp, tức độ trễ dưới thời gian chạy một lệnh `psql`. Câu cuối đo khoảng cách từ giao dịch cuối cùng mà replica đã áp tới hiện tại; khi database đang rảnh, con số này chỉ cho biết lần ghi gần nhất cách đây bao lâu, không phải độ trễ thật. Để theo dõi độ trễ khi có tải, dùng metric `ReplicaLag` của CloudWatch (Bài 47).

Độ trễ nhỏ không có nghĩa là không có độ trễ. Replica nhận thay đổi bất đồng bộ: khi máy chính bận ghi nhiều, replica có thể chậm vài giây hay lâu hơn. Đọc từ replica ngay sau khi ghi có thể chưa thấy dữ liệu mới. Với todo API, người dùng thêm một todo rồi tải lại danh sách; nếu thấy thiếu, họ sẽ nghĩ app lỗi. Những trang cần "đọc thấy điều mình vừa ghi" nên đọc từ máy chính.

##### 3.5. App đọc từ replica

Code của app đã chuẩn bị sẵn từ Bài 28: biến `DB_READ_HOST`, nếu có, được dùng cho các câu đọc; câu ghi vẫn đi tới `DB_HOST`. Stack `infra/asg` thêm một biến:

```hcl
variable "db_read_host" {
  description = "Bài 29: endpoint của read replica (output replica_endpoint của stack infra/db). Rỗng: đọc từ db_host."
  type        = string
  default     = ""
}
```

Launch template truyền biến này vào user data (`db_read_host = var.db_read_host`), và user data thêm một dòng vào file cấu hình khi biến có giá trị:

```bash
DB_HOST=${db_host}
%{ if db_read_host != "" ~}
DB_READ_HOST=${db_read_host}
%{ endif ~}
```

Với `db_read_host` rỗng, nội dung user data giữ nguyên từng ký tự, nên `terraform plan` không đòi thay máy; tôi đã kiểm tra điều này trước khi đặt giá trị. Thêm endpoint của replica vào `terraform.tfvars` và `apply`; instance refresh thay hai máy. Trên một máy mới:

```
# i-0b2086a7570a8abec: grep DB_ /etc/todo-api.env
DB_HOST=todo-db-tf.cx5xaf1mibdu.ap-southeast-1.rds.amazonaws.com
DB_READ_HOST=todo-db-tf-replica.cx5xaf1mibdu.ap-southeast-1.rds.amazonaws.com
DB_SECRET_ARN=arn:aws:secretsmanager:ap-southeast-1:111122223333:secret:todo-db-tf-master-BtbB1l
```

##### 3.6. Một lần apply không đọc plan

Phần này không có trong kế hoạch. Khi thêm RDS Proxy ở mục 5, tôi chạy `terraform apply -auto-approve` mà không đọc plan trước. Ngay sau đó, API bắt đầu trả 503 cho mọi câu đọc, và danh sách database cho thấy:

```
todo-db-pitr	creating
todo-db-tf	available
todo-db-tf-replica	deleting
```

Replica đang bị xoá. Log của lần apply ghi rõ lý do:

```
  # aws_db_instance.replica[0] must be replaced
      - storage_encrypted                     = true -> null # forces replacement
```

Bản đầu của `replica.tf` không khai báo `storage_encrypted`. Replica luôn mã hoá giống nguồn, nên giá trị thật là `true`; Terraform so với code (không khai báo, tức `null`), thấy khác, và vì thuộc tính này không sửa được tại chỗ, nó **xoá rồi tạo lại** replica. Sau khi tạo replica, tôi không chạy lại `plan`, nên đã không thấy sự khác biệt này sớm hơn. Tệ hơn, bước tạo lại thất bại vì lúc đó database nguồn đang bận:

```
Error: creating RDS DB Instance (read replica) (todo-db-tf-replica): ... InvalidDBInstanceState: DB instance is not in the available state
```

App đọc từ một endpoint không còn tồn tại, nên mọi câu đọc lỗi cho tới khi replica được tạo lại, khoảng 20 phút. Dữ liệu không mất, vì replica chỉ là bản sao. Tôi thêm `storage_encrypted = true` vào `replica.tf`, chạy `plan` và **đọc** nó (`Plan: 1 to add, 0 to change, 0 to destroy`), rồi mới `apply`; lần `plan` sau đó trả về không thay đổi gì.

Có ba bài học. Một: luôn chạy `plan`, đọc các dòng `must be replaced` và `destroy`, rồi mới `apply`; đừng dùng `-auto-approve` với stack có database. Hai: sau khi tạo resource mới, chạy `plan` thêm một lần nữa; nếu nó vẫn đòi đổi gì đó, code chưa khớp thực tế. Ba: một read replica không phải là thành phần có tính sẵn sàng cao. Nếu replica mất, app nên quay về đọc từ máy chính thay vì lỗi; code của todo API chưa làm điều này.

#### 4. Sao lưu và khôi phục về một thời điểm

Multi-AZ và read replica bảo vệ khỏi máy hỏng, nhưng không bảo vệ khỏi **lỗi của người**. Một câu `DELETE` nhầm được chép ngay sang standby và replica. Thứ cứu được dữ liệu trong trường hợp này là bản sao lưu.

##### 4.1. RDS sao lưu những gì

RDS có hai loại bản sao lưu:

| | Automated backup | Manual snapshot |
|---|---|---|
| Ai tạo | RDS, mỗi ngày trong backup window, cộng log giao dịch | Bạn, bằng **Take snapshot** hoặc API |
| Giữ bao lâu | 1 tới 35 ngày (`backup_retention_period`), tự xoá khi hết hạn | Tới khi bạn xoá, kể cả sau khi xoá database |
| Khôi phục về | **Bất kỳ giây nào** trong khoảng giữ lại | Đúng thời điểm chụp |
| Dùng khi | Lỗi người, hỏng dữ liệu, cần quay về vài phút trước | Trước khi nâng phiên bản, giữ lâu dài, chia sẻ sang tài khoản khác |

Khả năng khôi phục tới từng giây đến từ **log giao dịch**: RDS chép log giao dịch lên S3 khoảng 5 phút một lần. Khi khôi phục, RDS lấy bản sao lưu hằng ngày gần nhất trước thời điểm bạn chọn, rồi áp log giao dịch tới đúng thời điểm đó. Vì log được chép theo chu kỳ, thời điểm muộn nhất khôi phục được (**latest restorable time**) thường chậm hơn hiện tại khoảng 5 phút. Đây cũng là RPO của automated backup khi cả database mất hẳn: tối đa khoảng 5 phút dữ liệu.

Một điều đề thi rất hay hỏi: **khôi phục luôn tạo một database mới**, với endpoint mới. RDS không ghi đè database đang chạy. Sau khi khôi phục, bạn chọn hoặc chuyển app sang database mới, hoặc chép phần dữ liệu bị mất từ database mới về database cũ.

##### 4.2. Một lần xoá nhầm

Đọc danh sách todo và ghi lại giờ, chờ 20 giây, rồi "lỡ tay" xoá hết:

```
$ psql "$PRIMARY" -c "select id, title from todos order by id;" -c "select now();"
 id |        title        
----+---------------------
  1 | Lưu trong RDS
  2 | Máy nào cũng thấy
  3 | check-28 1797141332
  4 | check-28 1797141414
  5 | check-28 1797141503
(5 rows)

              now              
-------------------------------
 2026-12-13 06:38:47.870423+00
(1 row)

# 20 giây sau: "lỡ tay" xoá hết
$ psql "$PRIMARY" -c "delete from todos;" -c "select now();"
DELETE 5
              now              
-------------------------------
 2026-12-13 06:39:08.725669+00
(1 row)
```

Năm dòng đã mất, giờ trên server là UTC. Thời điểm cần khôi phục là bất kỳ lúc nào giữa 06:38:47 và 06:39:08; tôi chọn `06:39:00`.

##### 4.3. Form khôi phục trên console

Trên trang của `todo-db-tf`, **Actions**, **Restore to point in time**:

![Restore to point in time, Restore time: Latest restorable time December 13, 2026, 13:33:48 (UTC+7:00) đang chọn, hoặc Custom date and time]({{ site.baseurl }}/assets/images/post_252/console-06-pitr-time.jpg)

Trang được mở lúc khoảng 13:40 giờ Việt Nam, nhưng **Latest restorable time** chỉ là 13:33:48, đúng như mục 4.1 nói. Thời điểm 13:39:00 (06:39:00 UTC) chưa khôi phục được; phải chờ lần chép log tiếp theo. Chọn **Custom date and time** để nhập thời điểm cụ thể, theo giờ địa phương của trình duyệt:

![Custom date and time đang chọn: ô Date dạng YYYY/MM/DD, ô Time giờ phút và giây, múi giờ UTC+7:00]({{ site.baseurl }}/assets/images/post_252/console-07-pitr-custom.jpg)

Phần còn lại của form giống form tạo database ở Bài 28, và điền sẵn theo database nguồn: subnet group `todo-db-tf`, Security Group `todo-db-tf-sg`. Tôi không gửi form này mà dùng CLI, để thấy rõ những gì phải tự khai báo.

##### 4.4. Khôi phục bằng CLI

Chờ tới khi latest restorable time vượt qua 06:39:00 (lúc 06:46:44, nó là 06:43:48), rồi chạy:

```
$ aws rds restore-db-instance-to-point-in-time --source-db-instance-identifier todo-db-tf \
  --target-db-instance-identifier todo-db-pitr --restore-time 2026-12-13T06:39:00Z \
  --db-instance-class db.t4g.micro --no-multi-az --db-subnet-group-name todo-db-tf \
  --vpc-security-group-ids $DB_SG --db-parameter-group-name todo-pg18-tf --no-publicly-accessible \
  --tags Key=Project,Value=aws-lab --query "DBInstance.[DBInstanceIdentifier,DBInstanceStatus]" --output text
todo-db-pitr	creating
```

Khác với console, CLI **không** điền sẵn gì theo database nguồn. Nếu bỏ `--vpc-security-group-ids`, database mới nhận Security Group mặc định của VPC, và máy app không kết nối được. Nếu bỏ `--db-parameter-group-name`, nó dùng parameter group mặc định. Nếu bỏ `--db-instance-class` hay `--no-multi-az`, nó lấy theo nguồn, tức Multi-AZ, đắt gấp đôi. Sự kiện của database mới:

```
2026-12-13T06:53:12.806000+00:00	Restored from DB instance todo-db-tf to 2026-12-13 06:39:00.0
2026-12-13T06:53:37.029000+00:00	DB instance restarted
2026-12-13T06:55:04.615000+00:00	Backing up DB instance
2026-12-13T06:57:36.828000+00:00	Finished DB Instance backup
```

Database mới khởi động lúc 06:53:37, khoảng 6 phút sau lệnh khôi phục, rồi chụp bản sao lưu đầu tiên và chuyển sang trạng thái `available` lúc 06:57:36. Chuyển cổng tới nó (`bash db-forward.sh todo-db-pitr 15435`) và đọc bảng:

```
 id |        title        
----+---------------------
  1 | Lưu trong RDS
  2 | Máy nào cũng thấy
  3 | check-28 1797141332
  4 | check-28 1797141414
  5 | check-28 1797141503
(5 rows)
```

Năm dòng đã trở lại, đúng như lúc 06:38:47.

##### 4.5. Đưa dữ liệu về database đang chạy

Có hai cách dùng database vừa khôi phục. Cách thứ nhất là chuyển app sang nó: nhanh, nhưng mọi dữ liệu ghi vào database cũ **sau** thời điểm khôi phục sẽ không có ở database mới. Trong lab, sau lúc xoá, tôi đã thêm một todo mới ("Ghi vào primary", id 7). Cách thứ hai là chép phần dữ liệu bị mất từ database khôi phục về database đang chạy, giữ nguyên dữ liệu mới. Tôi chọn cách thứ hai, dùng lệnh `\copy` của `psql` qua một file CSV trên laptop:

```bash
psql "$PITR" -c "\copy todos to 'todos-restored.csv' csv"
psql "$PRIMARY" -c "select id, title from todos order by id;"
psql "$PRIMARY" -c "\copy todos from 'todos-restored.csv' csv" -c "select id, title from todos order by id;"
```

```
COPY 5
 id |      title      
----+-----------------
  7 | Ghi vào primary
(1 row)

COPY 5
 id |        title        
----+---------------------
  1 | Lưu trong RDS
  2 | Máy nào cũng thấy
  3 | check-28 1797141332
  4 | check-28 1797141414
  5 | check-28 1797141503
  7 | Ghi vào primary
(6 rows)
```

Năm dòng cũ trở lại cạnh dòng mới. Với dữ liệu thật, bước này cần cẩn thận hơn: khoá trùng, quan hệ giữa các bảng, và dữ liệu đã bị sửa sau thời điểm khôi phục. Xong việc, xoá database khôi phục để không tốn tiền:

```bash
aws rds delete-db-instance --db-instance-identifier todo-db-pitr --skip-final-snapshot --delete-automated-backups \
  --query "DBInstance.DBInstanceStatus"
```

```
"deleting"
```

Từ lúc xoá nhầm (06:39) tới lúc database khôi phục sẵn sàng (06:57), mất khoảng 18 phút, trong đó khoảng 8 phút là chờ log giao dịch được chép lên S3. Đó là RTO thực tế của cách khôi phục này với một database nhỏ; database lớn mất lâu hơn nhiều, vì RDS phải dựng ổ từ bản sao lưu.

#### 5. RDS Proxy

Phần cuối giải quyết hai vấn đề về **kết nối**. Thứ nhất, mỗi kết nối PostgreSQL là một tiến trình trên server, tốn bộ nhớ, và `db.t4g.micro` chỉ cho tối đa 79 kết nối (Bài 28, mục 5.4). Khi số máy app tăng, hay khi app chạy trên Lambda (Bài 42) với hàng trăm bản chạy song song, mỗi bản mở kết nối riêng, database hết kết nối rất nhanh. Thứ hai, khi failover, app phải chờ DNS đổi sang máy mới và tự kết nối lại.

**RDS Proxy** là một dịch vụ đứng giữa app và database. App kết nối tới proxy như kết nối tới PostgreSQL. Proxy giữ một nhóm kết nối tới database và cho các kết nối của app dùng chung (**connection pooling**). Khi database failover, proxy tự phát hiện máy chính mới mà không chờ DNS, và giữ kết nối của app trong lúc chờ thay vì cắt ngang.

##### 5.1. Proxy bằng Terraform

Proxy cần bốn thứ: Security Group của riêng nó, quyền đi tới database, một IAM role để đọc secret (proxy đăng nhập vào database bằng secret, giống app), và một **target group** trỏ tới database. File `infra/db/proxy.tf`:

```hcl
# Bài 29: RDS Proxy đứng giữa app và database: gom kết nối, và giữ kết nối của app khi failover.
resource "aws_security_group" "proxy" {
  count       = var.enable_proxy ? 1 : 0
  name        = "todo-db-proxy-sg"
  description = "RDS Proxy for todo: 5432 from the app"
  vpc_id      = data.aws_vpc.main.id
  tags        = { Name = "todo-db-proxy-sg" }
}

# app -> proxy
resource "aws_vpc_security_group_ingress_rule" "proxy_from_app" {
  count                        = var.enable_proxy ? 1 : 0
  security_group_id            = aws_security_group.proxy[0].id
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
  referenced_security_group_id = data.aws_security_group.app.id
}

# proxy -> database
resource "aws_vpc_security_group_egress_rule" "proxy_to_db" {
  count                        = var.enable_proxy ? 1 : 0
  security_group_id            = aws_security_group.proxy[0].id
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
  referenced_security_group_id = aws_security_group.db.id
}

resource "aws_vpc_security_group_ingress_rule" "db_from_proxy" {
  count                        = var.enable_proxy ? 1 : 0
  security_group_id            = aws_security_group.db.id
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
  referenced_security_group_id = aws_security_group.proxy[0].id
}

# Proxy đăng nhập vào database bằng secret, nên cần một IAM role đọc được secret đó
data "aws_iam_policy_document" "proxy_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["rds.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "proxy" {
  count              = var.enable_proxy ? 1 : 0
  name               = "todo-db-proxy-role"
  assume_role_policy = data.aws_iam_policy_document.proxy_assume.json
}

resource "aws_iam_role_policy" "proxy_secret" {
  count = var.enable_proxy ? 1 : 0
  name  = "read-db-secret"
  role  = aws_iam_role.proxy[0].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = "secretsmanager:GetSecretValue"
      Resource = aws_secretsmanager_secret.db_master.arn
    }]
  })
}

resource "aws_db_proxy" "todo" {
  count                  = var.enable_proxy ? 1 : 0
  name                   = "todo-db-proxy"
  engine_family          = "POSTGRESQL"
  role_arn               = aws_iam_role.proxy[0].arn
  vpc_subnet_ids         = data.aws_subnets.private.ids
  vpc_security_group_ids = [aws_security_group.proxy[0].id]
  require_tls            = true # app phải dùng TLS khi nối tới proxy
  idle_client_timeout    = 1800 # đóng kết nối của app sau 30 phút không dùng

  auth {
    auth_scheme = "SECRETS"
    secret_arn  = aws_secretsmanager_secret.db_master.arn
    iam_auth    = "DISABLED"
  }
}

resource "aws_db_proxy_default_target_group" "todo" {
  count         = var.enable_proxy ? 1 : 0
  db_proxy_name = aws_db_proxy.todo[0].name

  connection_pool_config {
    max_connections_percent      = 90 # proxy dùng tối đa 90% max_connections của database
    max_idle_connections_percent = 50
    connection_borrow_timeout    = 120 # app chờ tối đa 120 giây để mượn một kết nối
  }
}

resource "aws_db_proxy_target" "todo" {
  count                  = var.enable_proxy ? 1 : 0
  db_proxy_name          = aws_db_proxy.todo[0].name
  target_group_name      = aws_db_proxy_default_target_group.todo[0].name
  db_instance_identifier = aws_db_instance.todo.identifier
}
```

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| `engine_family` | Loại giao thức proxy nói | `POSTGRESQL` | `MYSQL` hoặc `SQLSERVER` theo engine |
| `auth` | Cách proxy đăng nhập vào database | Secret trong Secrets Manager | Thêm `iam_auth = "REQUIRED"` để app đăng nhập proxy bằng IAM thay vì mật khẩu |
| `require_tls` | App bắt buộc dùng TLS khi nối tới proxy | `true` | Luôn bật |
| `idle_client_timeout` | Đóng kết nối của app sau khoảng thời gian không dùng | 1800 giây | Ngắn hơn nếu client hay bỏ kết nối mà không đóng |
| `max_connections_percent` | Phần trăm `max_connections` của database mà proxy được dùng | 90 | Để dư chỗ cho kết nối quản trị hoặc app khác không qua proxy |
| `max_idle_connections_percent` | Số kết nối rảnh proxy giữ lại | 50 | Thấp hơn để giải phóng tài nguyên database khi ít tải |
| `connection_borrow_timeout` | App chờ tối đa bao lâu để mượn một kết nối khi pool đầy | 120 giây | Ngắn hơn để app báo lỗi sớm thay vì treo |

Đặt `enable_proxy = true` rồi chạy `plan`, đọc kỹ, và `apply`. Tạo proxy mất 9 phút:

```
aws_db_proxy.todo[0]: Creation complete after 9m0s [id=todo-db-proxy]
aws_db_proxy_default_target_group.todo[0]: Creation complete after 0s [id=todo-db-proxy]
aws_db_proxy_target.todo[0]: Creation complete after 1s [id=todo-db-proxy/default/RDS_INSTANCE/todo-db-tf]
```

Terraform báo xong, nhưng proxy chưa dùng được ngay:

```
$ aws rds describe-db-proxies --db-proxy-name todo-db-proxy --query "DBProxies[0].[Status,Endpoint,RequireTLS,IdleClientTimeout]" --output text
available	todo-db-proxy.proxy-cx5xaf1mibdu.ap-southeast-1.rds.amazonaws.com	True	1800
$ aws rds describe-db-proxy-targets --db-proxy-name todo-db-proxy --query "Targets[].[Type,RdsResourceId,Endpoint,TargetHealth.State,TargetHealth.Reason,TargetHealth.Description]" --output text
RDS_INSTANCE	todo-db-tf	todo-db-tf.cx5xaf1mibdu.ap-southeast-1.rds.amazonaws.com	UNAVAILABLE	PENDING_PROXY_CAPACITY	DBProxy Target is waiting for proxy to scale to desired capacity

# kiểm tra lại mỗi 30 giây:
13:59:35 UNAVAILABLE	PENDING_PROXY_CAPACITY	DBProxy Target is waiting for proxy to scale to desired capacity
14:02:08 AVAILABLE	None	None
```

Target ở trạng thái `UNAVAILABLE` với lý do `PENDING_PROXY_CAPACITY` thêm vài phút sau khi Terraform báo xong, rồi mới `AVAILABLE`. Khi tự động hoá, đừng chỉ chờ proxy `available`; hãy chờ cả target.

##### 5.2. App ghi qua proxy

Đổi `db_host` trong `infra/asg/terraform.tfvars` sang endpoint của proxy (output `proxy_endpoint`), giữ `db_read_host` là replica. Plan chỉ sửa launch template và Auto Scaling Group; `apply` kích hoạt instance refresh. App không đổi dòng code nào: với app, proxy chính là PostgreSQL.

```
$ curl -s -X POST https://todo.example.com/api/todos -H "Content-Type: application/json" -d '{"title": "Qua RDS Proxy"}'
{"id": 8, "title": "Qua RDS Proxy", "created_at": 1797145735}
$ curl -s https://todo.example.com/api/todos
[{"id": 1, "title": "Lưu trong RDS", "created_at": 1797141071}, {"id": 2, "title": "Máy nào cũng thấy", "created_at": 1797141072}, {"id": 3, "title": "check-28 1797141332", "created_at": 1797141332}, {"id": 4, "title": "check-28 1797141414", "created_at": 1797141414}, {"id": 5, "title": "check-28 1797141503", "created_at": 1797141503}, {"id": 7, "title": "Ghi vào primary", "created_at": 1797144467}, {"id": 8, "title": "Qua RDS Proxy", "created_at": 1797145735}]
```

##### 5.3. Failover qua proxy

Lặp lại phép thử của mục 2.4, lần này với proxy. Vì câu đọc giờ đi tới replica và không bị failover của máy chính ảnh hưởng, tôi đo bằng câu **ghi**: script `watch-write.sh` giống `watch-api.sh`, nhưng gửi một `POST` mỗi giây và chờ mã 201.

```
$ aws rds reboot-db-instance --db-instance-identifier todo-db-tf --force-failover --query "DBInstance.DBInstanceStatus"
"rebooting"
$ aws rds describe-events --source-type db-instance --source-identifier todo-db-tf --duration 10 --query "Events[].[Date,Message]" --output text
2026-12-13T07:09:28.989000+00:00	Multi-AZ instance failover started. 
2026-12-13T07:09:45.694000+00:00	DB instance restarted
2026-12-13T07:10:08.880000+00:00	Multi-AZ instance failover completed
2026-12-13T07:10:08.880000+00:00	The user requested a failover of the DB instance.
# watch-write.sh (qua proxy):
14:09:05 201
14:09:30 000
14:09:43 201
201: 184, lỗi: 3
```

| | Không có proxy (mục 2.4) | Qua proxy |
|---|---|---|
| Khoảng thời gian có lỗi | khoảng 12 giây | khoảng 13 giây |
| Số request lỗi | 10 | 3 |
| Kiểu lỗi | 503 trả về ngay: app không kết nối được | `000`: curl hết 5 giây chờ, request bị giữ lại |

Khoảng thời gian bị ảnh hưởng gần như bằng nhau, vì database cần chừng ấy thời gian để failover. Khác biệt nằm ở cách lỗi xảy ra: không có proxy, mỗi request trong khoảng đó thất bại ngay; có proxy, proxy giữ kết nối của app và chờ máy chính mới, nên phần lớn request chỉ chậm đi. Ba request "lỗi" là do curl của tôi chỉ chờ 5 giây, và như đoạn dưới cho thấy, ít nhất một trong số đó thật ra đã thành công.

Có một chi tiết đáng chú ý. Sau phép thử, tôi xoá các dòng `watch-write` khỏi bảng:

```
DELETE 185
```

Script đếm được 184 request thành công, nhưng database có 185 dòng. Một trong ba request mà curl coi là lỗi thật ra **đã được ghi**: proxy giữ nó, đẩy nó tới máy chính mới, nhưng curl đã bỏ đi trước khi nhận câu trả lời. Đây là điều bạn sẽ gặp với mọi hệ thống phân tán: client hết thời gian chờ không có nghĩa là thao tác thất bại. Nếu client gửi lại, todo sẽ bị tạo hai lần. Cách chống là làm cho thao tác ghi **idempotent**, ví dụ client gửi kèm một mã duy nhất cho mỗi todo và server bỏ qua mã đã thấy.

#### 6. Kiểm tra

##### 6.1. Đọc lại cấu hình

| Thành phần | Cấu hình | Vì sao |
|---|---|---|
| `todo-db-tf` | Multi-AZ DB instance, standby ở AZ còn lại | Máy hoặc AZ hỏng: failover tự động, khoảng chục giây |
| `todo-db-tf-replica` | Read replica cùng region, chỉ đọc | Chia tải đọc; app đọc từ đây |
| Mật khẩu master | Secret `todo-db-tf-master`, đặt bằng tham số write-only | PostgreSQL có mật khẩu do RDS quản lý không tạo được replica; mật khẩu không nằm trong state |
| Sao lưu | Automated backup 7 ngày, log giao dịch khoảng 5 phút một lần | Khôi phục về bất kỳ giây nào trong 7 ngày, RPO khoảng 5 phút |
| `todo-db-proxy` | Proxy trước máy chính, TLS bắt buộc | Gom kết nối; giữ kết nối của app khi failover |

##### 6.2. Chạy script kiểm tra

```bash
#!/bin/bash
# Kiểm tra Bài 29. Dùng: DOMAIN=example.com bash check-29.sh
D=${DOMAIN:?đặt DOMAIN}; ok=0; fail=0
check() { if [ "$2" = "$3" ]; then echo "PASS  $1 ($2)"; ok=$((ok+1)); else echo "FAIL  $1: được $2, cần $3"; fail=$((fail+1)); fi; }

M=$(aws rds describe-db-instances --db-instance-identifier todo-db-tf --query "DBInstances[0].[MultiAZ,SecondaryAvailabilityZone!=null]" --output text | tr '\t' ' ')
check "1. todo-db-tf là Multi-AZ, có standby" "$M" "True True"

R=$(aws rds describe-db-instances --db-instance-identifier todo-db-tf-replica --query "DBInstances[0].[DBInstanceStatus,ReadReplicaSourceDBInstanceIdentifier]" --output text | tr '\t' ' ')
check "2. read replica chạy, nguồn là todo-db-tf" "$R" "available todo-db-tf"

B=$(aws rds describe-db-instances --db-instance-identifier todo-db-tf --query "DBInstances[0].BackupRetentionPeriod" --output text)
check "3. automated backup giữ 7 ngày" "$B" "7"

L=$(aws rds describe-db-instances --db-instance-identifier todo-db-tf --query "DBInstances[0].LatestRestorableTime" --output text)
AGE=$(python3 -c "import sys,datetime as d; print(int((d.datetime.now(d.timezone.utc)-d.datetime.fromisoformat(sys.argv[1])).total_seconds()))" "$L")
check "4. latest restorable time cách hiện tại dưới 10 phút" "$([ $AGE -lt 600 ] && echo yes || echo no)" "yes"

T=$(aws rds describe-db-proxy-targets --db-proxy-name todo-db-proxy --query "Targets[0].TargetHealth.State" --output text)
check "5. RDS Proxy: target healthy" "$T" "AVAILABLE"

TITLE="check-29 $(date +%s)"
CODE=$(curl -s -o /dev/null -w "%{http_code}" -X POST https://todo.$D/api/todos -H "Content-Type: application/json" -d "{\"title\": \"$TITLE\"}")
check "6. ghi qua proxy" "$CODE" "201"
sleep 1
SEEN=$(curl -s https://todo.$D/api/todos | grep -c "$TITLE")
check "7. đọc từ replica thấy todo vừa ghi" "$SEEN" "1"

echo "$ok PASS, $fail FAIL"
```

```
PASS  1. todo-db-tf là Multi-AZ, có standby (True True)
PASS  2. read replica chạy, nguồn là todo-db-tf (available todo-db-tf)
PASS  3. automated backup giữ 7 ngày (7)
PASS  4. latest restorable time cách hiện tại dưới 10 phút (yes)
PASS  5. RDS Proxy: target healthy (AVAILABLE)
PASS  6. ghi qua proxy (201)
PASS  7. đọc từ replica thấy todo vừa ghi (1)
7 PASS, 0 FAIL
```

#### Dọn tài nguyên

Bài 30 chuyển dữ liệu từ `todo-db-tf` sang Aurora, nên database này còn được dùng, nhưng replica, proxy và standby của Multi-AZ thì không. Ba thứ đó tốn thêm khoảng 0,09 USD mỗi giờ, nên tôi tắt chúng ngay. Thứ tự quan trọng: **app trước, database sau**. Nếu xoá proxy và replica khi app còn dùng chúng, mọi request sẽ lỗi.

Bước một, đưa app về kết nối thẳng tới database: trong `infra/asg/terraform.tfvars`, đặt `db_host` lại thành endpoint của `todo-db-tf` và xoá dòng `db_read_host`. Plan chỉ sửa launch template và Auto Scaling Group; sau khi `apply`, chờ instance refresh xong (279 giây) và kiểm tra API trả 200.

Bước hai, trong `infra/db/terraform.tfvars`:

```hcl
multi_az     = false
read_replica = false
enable_proxy = false
```

Plan cho thấy đúng những gì cần xoá, và chỉ một thay đổi trên `todo-db-tf`:

```
  # aws_db_instance.replica[0] will be destroyed
  # aws_db_instance.todo will be updated in-place
      ~ multi_az                              = true -> false
  # aws_db_proxy.todo[0] will be destroyed
  ...
Plan: 0 to add, 1 to change, 10 to destroy.
```

Lần `apply` đầu xoá xong replica (1 phút 51 giây) và proxy (5 phút 17 giây), nhưng bước tắt Multi-AZ lỗi:

```
Error: updating RDS DB Instance (todo-db-tf): operation error RDS: ModifyDBInstance, https response error StatusCode: 400,
RequestID: e4423757-c7b8-4a2e-adf9-0c7b59160a76, InvalidDBInstanceState: Database instance is not in available state.
```

Xoá replica cũng làm database nguồn bận một lúc. Chờ nó `available` (`aws rds wait db-instance-available --db-instance-identifier todo-db-tf`), chạy lại `plan` (giờ chỉ còn `multi_az = true -> false`) và `apply`; lần này xong sau 4 phút 35 giây, và `plan` tiếp theo không còn thay đổi nào. Với Terraform, lỗi giữa chừng không làm hỏng gì: những gì đã xong được ghi vào state, lần chạy sau chỉ làm phần còn lại.

Database khôi phục `todo-db-pitr` đã xoá ở mục 4.5. Nếu bạn dừng series ở đây, xoá toàn bộ theo thứ tự ở phần Dọn tài nguyên của Bài 28; secret `todo-db-tf-master` có `recovery_window_in_days = 0` nên bị xoá ngay cùng stack `infra/db`.

#### Tóm tắt

- **Multi-AZ** (dạng DB instance): một standby ở AZ khác, chép **đồng bộ**, không đọc được, tự failover khi máy chính hoặc AZ hỏng. Endpoint giữ nguyên, DNS đổi sang máy mới. Lab đo được khoảng 12 giây lỗi.
- **Multi-AZ DB cluster**: một writer, hai reader đọc được, cần 3 AZ, failover nhanh hơn; chỉ PostgreSQL và MySQL.
- Chuyển sang Multi-AZ không gây gián đoạn nhưng có thể làm database chậm trong lúc chuyển.
- **Read replica**: chép **bất đồng bộ**, chỉ đọc, endpoint riêng, có thể ở region khác. Không tự failover; phải **promote**. Nguồn phải bật automated backup.
- Với PostgreSQL, database có mật khẩu do RDS quản lý (**ManageMasterUserPassword**) không tạo được read replica. Dùng secret tự quản lý; trong Terraform, tham số **write-only** và **ephemeral resource** giữ mật khẩu ngoài state.
- Đổi secret của một app đang chạy phải theo thứ tự: secret mới có mật khẩu hiện tại, deploy app, rồi mới đổi mật khẩu.
- **Automated backup**: bản sao lưu hằng ngày cộng log giao dịch khoảng 5 phút một lần, giữ 1 tới 35 ngày, khôi phục về **bất kỳ giây nào**. Latest restorable time chậm khoảng 5 phút.
- **Khôi phục luôn tạo database mới**. Khi dùng CLI, khai báo rõ Security Group, subnet group, parameter group và cỡ máy.
- **RDS Proxy**: gom kết nối, giữ kết nối của app khi failover, đọc mật khẩu từ Secrets Manager. Hữu ích nhất với Lambda và app mở nhiều kết nối ngắn.
- Client hết thời gian chờ không có nghĩa là thao tác thất bại; thao tác ghi nên idempotent.
- Luôn đọc `terraform plan` trước khi `apply`, nhất là các dòng `must be replaced` và `destroy`.

#### Góc ôn thi SAA

| Đề nói | Nghĩ ngay tới |
|---|---|
| "Database phải tự chạy lại khi máy hoặc AZ hỏng, không mất dữ liệu đã commit" | **Multi-AZ** (đồng bộ, failover tự động) |
| "Giảm tải đọc cho database, báo cáo làm chậm app" | **Read replica**, app gửi câu đọc tới endpoint của replica |
| "Standby của Multi-AZ có dùng để đọc được không" | **Không** (dạng DB instance). Dạng **Multi-AZ DB cluster** thì có reader đọc được |
| "Khôi phục dữ liệu bị xoá nhầm lúc 10:05" | **Point-in-time restore** về 10:04, ra một **database mới** |
| "Giữ bản sao lưu lâu hơn 35 ngày" | **Manual snapshot**, hoặc AWS Backup |
| "Khôi phục ở region khác khi cả region gặp sự cố, RPO thấp" | **Cross-region read replica** (promote khi cần), hoặc chép automated backup sang region khác |
| "Read replica cần thành database độc lập ghi được" | **Promote** read replica |
| "Lambda mở quá nhiều kết nối, database hết kết nối" | **RDS Proxy** |
| "Giảm thời gian app bị ảnh hưởng khi failover" | **RDS Proxy** (không chờ DNS, giữ kết nối) |
| "Chuyển sang Multi-AZ mà không ảnh hưởng hiệu năng production" | Tạo read replica, bật Multi-AZ cho replica, rồi promote |
| "Failover đồng bộ hay bất đồng bộ" | Multi-AZ: **đồng bộ**. Read replica: **bất đồng bộ** |
| "Kiểm tra app chịu được failover" | `reboot` với **force failover** |

#### Câu hỏi ôn tập

**Câu 1.** Một công ty chạy RDS for PostgreSQL Single-AZ. Yêu cầu mới: nếu AZ chứa database gặp sự cố, database phải tự chạy lại trong vài phút mà không mất giao dịch đã commit, và không phải sửa cấu hình app. Nên làm gì?

- A. Tạo một read replica ở AZ khác.
- B. Bật Multi-AZ cho database.
- C. Bật automated backup với thời gian giữ 35 ngày.
- D. Tạo snapshot mỗi giờ bằng EventBridge Scheduler.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Multi-AZ chép đồng bộ sang standby ở AZ khác và tự failover; endpoint giữ nguyên nên app không phải đổi (mục 2). A chép bất đồng bộ, có thể mất giao dịch, và không tự failover; app phải đổi endpoint sau khi promote. C và D khôi phục ra database mới, mất nhiều thời gian hơn và mất dữ liệu sau bản sao lưu cuối.
</details>

**Câu 2.** Một trang thương mại điện tử dùng RDS for MySQL Multi-AZ. Mỗi tối, đội phân tích chạy báo cáo nặng khiến trang web chậm hẳn. Cách nào giảm ảnh hưởng tới trang web mà ít thay đổi nhất?

- A. Cho báo cáo chạy trên standby của Multi-AZ.
- B. Tạo một read replica và cho báo cáo chạy trên endpoint của replica.
- C. Tăng cỡ máy database gấp đôi.
- D. Đặt RDS Proxy trước database.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Read replica nhận câu đọc, tách tải báo cáo khỏi máy chính (mục 3). A không được: standby của Multi-AZ DB instance không nhận kết nối. C tốn kém và báo cáo vẫn tranh tài nguyên với trang web. D gom kết nối nhưng không giảm tải truy vấn.
</details>

**Câu 3.** Lúc 14:20, một kỹ sư chạy nhầm lệnh xoá dữ liệu trên RDS for PostgreSQL có automated backup giữ 7 ngày. Lệnh chạy xong lúc 14:21. Cách nào khôi phục dữ liệu với ít mất mát nhất?

- A. Failover Multi-AZ để chuyển sang standby còn dữ liệu cũ.
- B. Point-in-time restore về 14:19 ra một database mới, rồi chép dữ liệu bị mất về database đang chạy hoặc chuyển app sang database mới.
- C. Khôi phục từ automated snapshot gần nhất đè lên database hiện tại.
- D. Promote read replica.

<details markdown="1">
<summary>Đáp án</summary>

**B.** PITR khôi phục về đúng giây trước lúc xoá, luôn ra database mới (mục 4). A và D không giúp: lệnh xoá đã được chép sang standby (đồng bộ) và replica (gần như ngay lập tức). C sai hai chỗ: snapshot hằng ngày có thể cũ hàng giờ, và RDS không khôi phục đè lên database đang chạy.
</details>

**Câu 4.** Một ứng dụng serverless dùng hàng trăm Lambda function chạy song song, mỗi lần chạy mở một kết nối tới RDS for PostgreSQL. Lúc cao điểm, database báo lỗi "too many connections" và CPU tăng vọt vì mở và đóng kết nối liên tục. Nên làm gì?

- A. Tăng `max_connections` trong parameter group lên 5000.
- B. Đặt RDS Proxy trước database và cho Lambda kết nối tới endpoint của proxy.
- C. Tạo thêm read replica.
- D. Chuyển database sang Multi-AZ.

<details markdown="1">
<summary>Đáp án</summary>

**B.** RDS Proxy gom kết nối: hàng trăm Lambda dùng chung một số ít kết nối tới database (mục 5). A không giải quyết chi phí mở kết nối và có thể làm database hết bộ nhớ. C chỉ giúp câu đọc và mỗi replica cũng có giới hạn kết nối. D không liên quan tới số kết nối.
</details>

**Câu 5.** Một công ty cần khả năng khôi phục database RDS for PostgreSQL ở region khác nếu cả region chính gặp sự cố, với RPO dưới một phút và RTO dưới 30 phút. Cách nào đáp ứng?

- A. Bật Multi-AZ.
- B. Tạo cross-region read replica ở region dự phòng; khi có sự cố, promote replica và chuyển app sang đó.
- C. Chép manual snapshot sang region khác mỗi ngày.
- D. Bật automated backup với thời gian giữ 35 ngày.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Cross-region read replica nhận thay đổi liên tục (độ trễ thường vài giây), và promote chỉ mất vài phút. A chỉ bảo vệ trong một region. C có RPO tới một ngày. D chỉ khôi phục trong cùng region (trừ khi chép automated backup sang region khác, và khi đó RPO vẫn tính bằng phút cùng RTO dài hơn).
</details>

Database giờ đã có máy dự phòng, có bản sao để đọc và có thể khôi phục về bất kỳ giây nào. Bài 30 sẽ xem **Amazon Aurora**, phiên bản PostgreSQL mà AWS viết lại phần lưu trữ: dữ liệu luôn có sáu bản sao ở ba AZ, failover nhanh hơn, và với **Aurora Serverless v2**, database tự tăng giảm tài nguyên theo tải. Ta sẽ chuyển dữ liệu của todo từ `todo-db-tf` sang một cluster Aurora và so sánh hai lựa chọn.
