---
layout: post
title:  "253. AWS cho backend developer (Bài 30: Amazon Aurora: cluster, Serverless v2, Global Database, so với RDS)."
date:   2026-11-30 12:50:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, Aurora, PostgreSQL, Serverless, Terraform]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 30
---
Bài 29 đã làm database của todo API bền hơn: Multi-AZ, read replica, sao lưu và khôi phục, RDS Proxy. Nhưng các con số cũng cho thấy giới hạn của RDS. Mỗi read replica phải chép toàn bộ dữ liệu và luôn chậm hơn máy chính một chút; standby của Multi-AZ chỉ ngồi chờ; và dù app nhiều hay ít người dùng, database vẫn chạy cùng một cỡ máy, tính tiền cả ngày.

**Amazon Aurora** là database quan hệ AWS tự xây, tương thích với PostgreSQL và MySQL, giải quyết những điểm đó bằng cách thay toàn bộ phần lưu trữ. Bài này giải thích Aurora khác RDS ở đâu, đi qua form tạo cluster trên console, rồi chuyển dữ liệu của todo từ `todo-db-tf` sang một cluster **Aurora Serverless v2** mà gần như không làm gián đoạn câu đọc. Sau đó ta thêm reader, đo failover, và để cluster tự tạm dừng ở 0 ACU, kèm cái giá của việc đó.

> **Trong bài này**
> - **Bạn sẽ làm được:** chọn giữa Aurora và RDS; tạo cluster Aurora PostgreSQL Serverless v2 bằng Terraform như một Aurora read replica của database RDS; ngừng ghi, so LSN, promote và chuyển app sang Aurora; dùng cluster endpoint và reader endpoint; đo failover; bật tự tạm dừng và đo thời gian thức dậy.
> - **Thời gian:** khoảng 2 giờ, trong đó tạo cluster và chép dữ liệu mất khoảng 22 phút, thêm reader khoảng 6 phút, mỗi lần instance refresh của app khoảng 6 phút.
> - **Chi phí:** Serverless v2 0,20 USD mỗi ACU-giờ. Cluster hai instance ở mức tối thiểu 0,5 ACU tốn khoảng 0,20 USD mỗi giờ; ở 0 ACU khi tạm dừng thì chỉ còn tiền lưu trữ (0,11 USD mỗi GB-tháng). Cộng `todo-db-tf`, interface endpoint, ALB và hai máy app, cả lab khoảng 0,3 USD mỗi giờ.
> - **Cần có:** các stack `infra/network`, `infra/asg`, `infra/web`, `infra/db` sau Bài 29 (database `todo-db-tf` Single-AZ, secret `todo-db-tf-master`), và script `db-forward.sh`, `watch-api.sh`, `watch-write.sh` của Bài 28 và 29.
> - **Đề thi SAA-C03:** thuộc D2 (khả năng phục hồi), D3 (hiệu năng) và D4 (chi phí). Đề hay hỏi: Aurora khác RDS ở lưu trữ và replica, các loại endpoint, Serverless v2 cho tải thất thường, Global Database cho sự cố cả region.

> **Thuật ngữ trong bài**
> - **Cluster** (Aurora): một cluster volume cùng các instance dùng chung nó.
> - **Cluster volume**: phần lưu trữ dùng chung của cluster, giữ sáu bản sao dữ liệu trên ba AZ.
> - **Writer** (primary instance): instance duy nhất trong cluster nhận câu ghi.
> - **Reader** (Aurora Replica): instance chỉ đọc, đọc chung cluster volume, có thể thay writer khi lỗi.
> - **ACU** (Aurora Capacity Unit): đơn vị sức xử lý của Serverless v2, khoảng 2 GiB bộ nhớ cùng CPU và mạng tương ứng.
> - **Auto-pause**: Serverless v2 với min 0 ACU tự tạm dừng khi không có kết nối, và tự chạy lại khi có kết nối mới.
> - **LSN** (Log Sequence Number): vị trí trong log giao dịch của PostgreSQL, dùng để biết replica đã bắt kịp nguồn chưa.
> - **Promote** (Aurora read replica): biến cluster đang nhận dữ liệu từ RDS thành cluster độc lập, ghi được.


#### 1. Aurora khác RDS ở đâu

Ở Bài 28 và 29, mỗi RDS instance có **ổ đĩa riêng** của nó. Multi-AZ chép từng thay đổi sang ổ của máy dự phòng; read replica nhận bản sao qua replication của PostgreSQL và có ổ riêng nữa. Vì vậy, thêm một replica nghĩa là thêm một ổ cần đồng bộ, replica có độ trễ (*replica lag*), và theo AWS, failover của Multi-AZ thường mất một tới hai phút (database nhỏ và rảnh của Bài 29 mất 35 giây).

**Amazon Aurora** giữ nguyên phần engine (Aurora PostgreSQL nói chuyện như PostgreSQL, Aurora MySQL như MySQL, nên app không phải sửa gì) nhưng thay toàn bộ phần lưu trữ. Dữ liệu không nằm trên ổ EBS của từng máy, mà nằm trên một **cluster volume** dùng chung, trải trên **ba AZ**, mỗi AZ giữ **hai bản sao**, tức sáu bản sao cho mỗi mẩu dữ liệu. Máy chạy engine (gọi là **instance**) chỉ còn lo xử lý câu lệnh; mọi instance trong cluster đọc cùng một volume.

![Aurora cluster: một writer và các reader cùng đọc một cluster volume sáu bản sao trên ba AZ]({{ site.baseurl }}/assets/images/post_253/aurora-storage.svg)

Từ thiết kế đó có những khác biệt mà đề thi rất hay hỏi:

| | RDS PostgreSQL | Aurora PostgreSQL |
|---|---|---|
| Lưu trữ | Ổ EBS riêng mỗi instance, tự đặt dung lượng | Cluster volume dùng chung, tự tăng theo dữ liệu (tới 128 TiB, hoặc 256 TiB với một số phiên bản), chỉ trả phần đã dùng |
| Bản sao dữ liệu | 1 (thêm 1 nếu Multi-AZ) | 6 bản trên 3 AZ, ngay cả khi chỉ có một instance |
| Replica đọc | Tối đa 15, có ổ riêng, lag có thể tới vài giây | Tối đa 15 **Aurora Replica**, dùng chung volume, lag thường dưới 100 ms |
| Failover | Multi-AZ: khoảng 60 tới 120 giây | Một reader được nâng thành writer, thường dưới 30 giây |
| Endpoint | Một endpoint cho mỗi instance | **Cluster endpoint** (luôn trỏ writer), **reader endpoint** (chia đều cho các reader), endpoint riêng từng instance, custom endpoint |
| Tự co giãn sức xử lý | Không, phải đổi instance class | **Serverless v2**: tự tăng giảm theo ACU, có thể về 0 |
| Nhiều region | Cross-region read replica | **Global Database**: replica ở region khác, lag dưới 1 giây, chuyển region trong vài phút |
| Giá | Rẻ hơn ở tải nhỏ | Instance đắt hơn khoảng 20%, cộng tiền I/O (hoặc chọn I/O-Optimized) |

Tóm lại, Aurora đáng tiền khi bạn cần failover nhanh, nhiều replica đọc với lag thấp, dữ liệu lớn hoặc chạy nhiều region. Với một app nhỏ chỉ cần một database đáng tin, RDS Multi-AZ thường đủ và rẻ hơn.

##### 1.1. Serverless v2 và ACU

Với Aurora, mỗi instance có thể là **provisioned** (chọn instance class cố định như `db.r6g.large`) hoặc **Serverless v2**. Instance Serverless v2 (instance class `db.serverless`) không có cỡ cố định mà đo sức xử lý bằng **ACU** (Aurora Capacity Unit): mỗi ACU là khoảng 2 GiB bộ nhớ, kèm CPU và mạng tương ứng. Ở Singapore, mỗi ACU giá 0,20 USD một giờ với Aurora Standard. Bạn đặt khoảng **min** và **max** ACU; Aurora tăng giảm trong khoảng đó theo từng nửa ACU, chỉ trong vài giây, mà không ngắt kết nối. Min có thể đặt là **0**: khi không có kết nối nào trong một khoảng thời gian bạn chọn, instance **tự tạm dừng** và chỉ còn tính tiền lưu trữ; kết nối đầu tiên sau đó đánh thức nó dậy; theo AWS, việc này thường mất khoảng 15 giây, và lâu hơn nếu instance đã dừng quá 24 giờ.

Một cluster có thể trộn hai loại, ví dụ writer provisioned và reader Serverless v2. Lab của bài dùng Serverless v2 cho cả writer và reader, max 2 ACU, min 0,5 lúc đầu rồi 0 ở mục 6.

#### 2. Form tạo cluster Aurora trên console

Phần này đi qua những mục trên form **Create database** khác với form RDS của Bài 28. Ta không gửi form này: cluster của lab được tạo bằng Terraform ở mục 3, theo một cách khác, để mang luôn dữ liệu của `todo-db-tf` sang.

##### 2.1. Engine và kiểu co giãn

Vào **Aurora and RDS**, **Create database**. Ở **Engine type**, chọn **Aurora (PostgreSQL Compatible)**. Mục **Choose a database creation method** có **Full configuration** (tự chọn mọi tham số) và **Express configuration** (một cluster Serverless v2 với cấu hình có sẵn, tạo trong vài giây); chọn **Full configuration**, rồi template **Dev/Test**.

Mục mới là **Cluster scalability type**:

![Cluster scalability type: Aurora serverless (đang chọn), Limitless Database, Provisioned. Capacity range: Minimum capacity 2 ACU (4 GiB), Maximum capacity 16 ACU (32 GiB), 0 to 256 in increments of 0.5. Pause after inactivity 00:05:00, Enter a time from 5 minutes to 24 hours]({{ site.baseurl }}/assets/images/post_253/console-01-serverless-capacity.jpg)

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| **Aurora serverless** | Instance là `db.serverless`, sức xử lý tự tăng giảm trong khoảng ACU bạn đặt | Chọn | Tải lên xuống thất thường, môi trường dev và test, app mới chưa biết tải |
| **Provisioned** | Instance có cỡ cố định như `db.r7g.large`, giống RDS | Không | Tải đều, dự đoán được; khi đó provisioned (nhất là có Reserved Instance) rẻ hơn |
| **Limitless Database** | Chia dữ liệu ra nhiều máy (sharding) do Aurora quản lý | Không | Chỉ khi một writer, kể cả ở cỡ lớn nhất, không còn đủ sức ghi |
| **Minimum capacity** | ACU thấp nhất. 0 cho phép instance tự tạm dừng | Template Dev/Test đặt 2; lab dùng 0,5 rồi 0 | Đặt cao hơn nếu cần bộ nhớ đệm lớn sẵn sàng, vì khi ACU thấp, dữ liệu trong bộ nhớ bị bỏ bớt |
| **Maximum capacity** | ACU cao nhất, cũng là trần chi phí | Template đặt 16; lab dùng 2 | Theo mức tải cao nhất bạn chấp nhận trả tiền |
| **Pause after inactivity** | Không có kết nối nào trong khoảng này thì instance tạm dừng. Chỉ bật được khi min là 0 | 5 phút | Dài hơn nếu app có các đợt nghỉ ngắn, để không phải chờ khởi động lại liên tục |

Ghi chú trên form cho biết thêm: phiên bản nền tảng mới của Serverless v2 tăng được tới 384 ACU.

##### 2.2. Lưu trữ và Multi-AZ

Phần **Settings** (phiên bản, master user, Credentials management) và **Connectivity** giống Bài 28. Hai mục sau đây là của riêng Aurora:

![Cluster storage configuration: Aurora I/O-Optimized (đang chọn), Aurora Standard. Availability & durability, Multi-AZ deployment: Create an Aurora Replica or Reader node in a different AZ (đang chọn), Don't create an Aurora Replica]({{ site.baseurl }}/assets/images/post_253/console-02-storage-multiaz.jpg)

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| **Aurora Standard** | Trả tiền instance, lưu trữ (0,11 USD mỗi GB-tháng) và **từng lần đọc ghi** (0,22 USD mỗi triệu I/O) | Chọn, vì lab gần như không có I/O | Mặc định hợp lý khi tiền I/O dưới khoảng 25% tổng hoá đơn database |
| **Aurora I/O-Optimized** | Không tính tiền I/O, đổi lại instance đắt hơn (Serverless v2: 0,26 thay vì 0,20 USD mỗi ACU-giờ) và lưu trữ đắt hơn (0,248 USD mỗi GB-tháng) | Không. Lưu ý: console chọn sẵn mục này | Khi tiền I/O vượt khoảng 25% tổng chi phí database; chuyển sang I/O-Optimized được 30 ngày một lần, chuyển về Standard lúc nào cũng được |
| **Multi-AZ deployment** | Tạo thêm một reader ở AZ khác để thay writer khi lỗi | Lab thêm reader ở mục 5 | Production luôn nên có ít nhất một reader ở AZ khác |

Mục Multi-AZ ở đây khác hẳn RDS. Với Aurora, **dữ liệu** đã luôn có sáu bản trên ba AZ, kể cả khi cluster chỉ có một instance. Thứ mà "Multi-AZ" thêm vào là một **instance** dự phòng: không có reader, nếu writer hỏng, Aurora phải dựng lại một instance mới, mất lâu hơn nhiều so với chuyển sang một reader đang chạy.

##### 2.3. Aurora read replica của một database RDS

Ta đã có dữ liệu trong `todo-db-tf`. Cách chuyển nó sang Aurora gần như không cần ngừng app là tạo một **Aurora read replica**: một cluster Aurora nhận dữ liệu từ RDS giống như read replica ở Bài 29, rồi **promote** nó thành cluster độc lập. Trên trang của `todo-db-tf`, menu **Actions** có **Create Aurora read replica** (đã thấy ở hình 3.1 của Bài 29):

![Create Aurora read replica: Create an Amazon Aurora DB cluster that is a Read Replica of your source DB instance. The new DB cluster will have the same master username, master password, and database name as the source DB instance. DB engine version: Aurora PostgreSQL (Compatible with PostgreSQL 18.3). DB instance class: db.r7g.large. Multi-AZ deployment: No]({{ site.baseurl }}/assets/images/post_253/console-03-aurora-replica-form.jpg)

Câu đầu tiên của form là điểm mấu chốt: cluster mới dùng **cùng master user, cùng mật khẩu và cùng tên database** với nguồn. App chỉ cần đổi endpoint, không cần secret mới. Phiên bản Aurora phải tương thích với phiên bản của nguồn; ở đây `todo-db-tf` là PostgreSQL 18.3 và form chọn sẵn Aurora PostgreSQL 18.3. Instance class mặc định là `db.r7g.large`, nhưng danh sách có cả `db.serverless`.

Hai điểm cần biết trước khi dùng cách này: mỗi database RDS chỉ có được **một** Aurora read replica, và phải ngừng ghi vào nguồn một lúc khi promote. Mục 4 làm đúng các bước đó.

#### 3. Tạo cluster Aurora bằng Terraform

Cluster Aurora dùng lại mạng của database RDS (subnet group `todo-db-tf`, Security Group `todo-db-tf-sg`), nên tôi đặt nó trong cùng stack `infra/db`, ở file mới `aurora.tf`:

```hcl
# ---------- Bài 30: Aurora PostgreSQL Serverless v2 ----------
# Cluster được tạo như một Aurora read replica của todo-db-tf: Aurora tự chép
# toàn bộ dữ liệu rồi nhận thay đổi liên tục. Sau khi promote, đặt
# aurora_replicate = false để code khớp với cluster đã độc lập.
resource "aws_rds_cluster" "aurora" {
  count = var.aurora ? 1 : 0

  cluster_identifier = "todo-aurora"
  engine             = "aurora-postgresql"
  engine_version     = "18.3"
  engine_mode        = "provisioned" # Serverless v2 dùng engine_mode provisioned

  # Lấy dữ liệu, tên database, master user và mật khẩu từ RDS nguồn
  replication_source_identifier = var.aurora_replicate ? aws_db_instance.todo.arn : null

  db_subnet_group_name   = aws_db_subnet_group.todo.name
  vpc_security_group_ids = [aws_security_group.db.id]
  storage_encrypted      = true
  storage_type           = "" # "" là Aurora Standard; "aurora-iopt1" là I/O-Optimized

  serverlessv2_scaling_configuration {
    min_capacity             = var.aurora_min_acu
    max_capacity             = 2
    # Tự tạm dừng sau 5 phút không có kết nối. Chỉ đặt được khi min_capacity = 0;
    # với min > 0, AWS lưu giá trị 0, nên để null cho plan không báo khác biệt mãi.
    seconds_until_auto_pause = var.aurora_min_acu == 0 ? 300 : null
  }

  backup_retention_period = 7
  skip_final_snapshot     = true
  apply_immediately       = true
}

resource "aws_rds_cluster_instance" "aurora" {
  count = var.aurora ? var.aurora_instances : 0

  identifier         = "todo-aurora-${count.index + 1}"
  cluster_identifier = aws_rds_cluster.aurora[0].id
  instance_class     = "db.serverless"
  engine             = aws_rds_cluster.aurora[0].engine
  engine_version     = aws_rds_cluster.aurora[0].engine_version

  db_subnet_group_name = aws_db_subnet_group.todo.name
  publicly_accessible  = false
  promotion_tier       = 1 # tier 0 và 1: reader tăng giảm ACU theo writer, sẵn sàng thay writer
  apply_immediately    = true
}
```

Với Aurora, Terraform chia làm hai resource, đúng như cấu trúc ở mục 1: `aws_rds_cluster` là cluster (lưu trữ, sao lưu, mạng, khoảng ACU), còn `aws_rds_cluster_instance` là từng instance chạy engine. Vài chỗ cần giải thích:

- `engine_mode = "provisioned"`: dù dùng Serverless v2, cluster vẫn là `provisioned`. Giá trị `serverless` là của Aurora Serverless **v1**, đã ngừng hỗ trợ. Instance có `instance_class = "db.serverless"` mới là instance Serverless v2.
- `replication_source_identifier`: ARN của `todo-db-tf`. Có dòng này, cluster là Aurora read replica và lấy master user, mật khẩu, tên database từ nguồn, nên cluster không khai báo `master_username` hay mật khẩu.
- `storage_type = ""`: Aurora Standard. Khác với console, Terraform và API mặc định là Standard.
- `promotion_tier`: thứ tự ưu tiên khi chọn reader thay writer (0 cao nhất, 15 thấp nhất). Reader ở tier 0 và 1 còn có một tính chất riêng với Serverless v2: ACU của chúng tăng giảm theo writer, để khi thay writer, chúng đủ sức gánh tải ngay.

Bốn biến mới trong `variables.tf`:

```hcl
variable "aurora" {
  description = "Bài 30: tạo cluster Aurora PostgreSQL Serverless v2"
  type        = bool
  default     = false
}

variable "aurora_replicate" {
  description = "Bài 30: cluster Aurora là read replica của todo-db-tf (false sau khi promote)"
  type        = bool
  default     = true
}

variable "aurora_instances" {
  description = "Bài 30: số instance trong cluster Aurora (1 writer, còn lại là reader)"
  type        = number
  default     = 1
}

variable "aurora_min_acu" {
  description = "Bài 30: ACU tối thiểu của Serverless v2; 0 cho phép tự tạm dừng"
  type        = number
  default     = 0.5
}
```

Ban đầu cluster chỉ có một instance và min 0,5 ACU. Hai outputs mới:

```hcl
output "aurora_endpoint" { value = var.aurora ? aws_rds_cluster.aurora[0].endpoint : "" }
output "aurora_reader_endpoint" { value = var.aurora ? aws_rds_cluster.aurora[0].reader_endpoint : "" }
```

Đặt `aurora = true` trong `terraform.tfvars`, chạy `plan` và đọc kỹ: chỉ có hai resource mới, không có gì bị sửa hay xoá ở database đang chạy.

```
  # aws_rds_cluster.aurora[0] will be created
  # aws_rds_cluster_instance.aurora[0] will be created
Plan: 2 to add, 0 to change, 0 to destroy.
```

`apply`:

```
aws_rds_cluster.aurora[0]: Creation complete after 32s [id=todo-aurora]
aws_rds_cluster_instance.aurora[0]: Creation complete after 22m9s [id=todo-aurora-1]
Apply complete! Resources: 2 added, 0 changed, 0 destroyed.
```

Cluster được tạo trong 32 giây, nhưng instance đầu tiên mất 22 phút: đó là lúc Aurora chép dữ liệu từ `todo-db-tf` sang cluster volume. Sự kiện của cluster ghi lại quá trình này:

```bash
aws rds describe-events --source-type db-cluster --source-identifier todo-aurora --duration 60 \
  --query "Events[].[Date,Message]" --output text
```

```
2026-12-13T07:38:09.437000+00:00	DB cluster created as a new cluster
2026-12-13T07:53:50.945000+00:00	Successfully migrated from postgres 18.3 to aurora-postgresql 18.3
2026-12-13T07:55:52.218000+00:00	Cluster topology is updated.
```

Database của lab chỉ có vài chục dòng mà vẫn mất chừng ấy thời gian, nên đừng mong cách này nhanh với database nhỏ; database lớn còn mất lâu hơn. Trong lúc đó, trạng thái của cluster là `preparing-data-migration`, và app vẫn chạy bình thường trên `todo-db-tf`.

#### 4. Chuyển app sang Aurora

Cluster Aurora giờ là một bản sao đang chạy của `todo-db-tf`. Phần này kiểm tra bản sao đó, rồi chuyển app sang nó theo đúng thứ tự để không mất dữ liệu.

##### 4.1. Kiểm tra replication

Ngay sau khi tạo xong, danh sách sự kiện có thêm vài dòng đáng lo:

```
2026-12-13T07:58:38.057000+00:00	DB instance shutdown
2026-12-13T07:59:12.127000+00:00	DB instance created
2026-12-13T07:59:37.246000+00:00	DB instance shutdown
2026-12-13T07:59:38.104000+00:00	Replication has stopped.
```

Metric `RDSToAuroraPostgreSQLReplicaLag` (số giây Aurora chậm hơn nguồn) cũng trả về `-1` trong vài phút đầu, tức là chưa đo được. Thay vì đoán, ta hỏi thẳng hai database. Mở hai đường chuyển cổng bằng `db-forward.sh` của Bài 28: cổng 15433 tới `todo-db-tf`, cổng 15436 tới `todo-aurora-1`. Script được sửa thêm một chút để nhận cả tên endpoint thay cho tên instance; bản mới nằm trong mã nguồn của lab.

```bash
psql "$RDS" -c "select slot_name, slot_type, active from pg_replication_slots;" \
            -c "select state, sent_lsn, replay_lsn from pg_stat_replication;" \
            -c "select pg_current_wal_lsn();"
psql "$AURORA" -c "select pg_is_in_recovery(), pg_last_wal_replay_lsn();"
```

```
                   slot_name                   | slot_type | active
-----------------------------------------------+-----------+--------
 rds_ap_southeast_1_s24x2fefnsu4w5xngineedmazi | physical  | t
(1 row)

   state   |  sent_lsn  | replay_lsn
-----------+------------+------------
 streaming | 0/78000130 | 0/68000110
(1 row)

 pg_current_wal_lsn
--------------------
 0/78000130
(1 row)

 pg_is_in_recovery | pg_last_wal_replay_lsn
-------------------+------------------------
 t                 | 0/78000130
(1 row)
```

**LSN** (Log Sequence Number) là vị trí trong log giao dịch của PostgreSQL; mỗi thay đổi làm nó tăng lên. Nguồn có một replication slot đang hoạt động và đang gửi log (`streaming`). Vị trí cuối cùng nguồn đã ghi (`pg_current_wal_lsn`) bằng đúng vị trí cuối cùng Aurora đã áp (`pg_last_wal_replay_lsn`): Aurora đã bắt kịp. Sự kiện "Replication has stopped" chỉ là lúc instance khởi động lại, sau đó replication tự chạy tiếp. Cột `replay_lsn` ở nguồn là vị trí Aurora báo ngược lại cho nguồn, và trong lab nó cập nhật chậm hơn; con số đáng tin là vị trí đọc thẳng trên Aurora.

Thử thêm một todo qua API (ghi vào RDS) và đọc ở Aurora:

```
$ curl -s -X POST https://todo.example.com/api/todos -H "Content-Type: application/json" -d '{"title": "Ghi vào RDS, đọc ở Aurora"}'
{"id": 211, "title": "Ghi vào RDS, đọc ở Aurora", "created_at": 1797148871}
$ psql "$AURORA" -c "select id, title from todos order by id desc limit 2;" -c "insert into todos (title, created_at) values ('x', 0);"
 id  |           title           
-----+---------------------------
 211 | Ghi vào RDS, đọc ở Aurora
 210 | check-29 1797146027
(2 rows)

ERROR:  cannot execute INSERT in a read-only transaction
```

Dòng mới có ngay ở Aurora, và Aurora từ chối ghi vì nó vẫn là replica.

##### 4.2. Thứ tự chuyển đổi

Đây là chỗ dễ làm sai nhất. Sau khi promote, Aurora không nhận thay đổi từ RDS nữa. Nếu app vẫn ghi vào RDS sau thời điểm đó, những dòng ấy sẽ không bao giờ sang Aurora. Ngược lại, chuyển app sang Aurora **trước** khi promote cũng không được: lúc khởi động, app chạy `CREATE TABLE IF NOT EXISTS`, và Aurora khi còn là replica từ chối câu này:

```
$ psql "$AURORA" -c "CREATE TABLE IF NOT EXISTS todos (id SERIAL PRIMARY KEY, title TEXT NOT NULL, created_at BIGINT NOT NULL)"
ERROR:  cannot execute CREATE TABLE in a read-only transaction
```

Máy app mới sẽ không khởi động được, health check không qua, và instance refresh không xong. Vì vậy, thứ tự là:

1. Ngừng ghi vào RDS (đặt database ở chế độ chỉ đọc).
2. So LSN để chắc Aurora đã nhận mọi thay đổi.
3. Promote Aurora.
4. Bỏ chế độ chỉ đọc trên Aurora, vì thiết lập ở bước 1 cũng đã được chép sang.
5. Chuyển app sang cluster endpoint của Aurora.

Từ bước 1 tới bước 5, app vẫn đọc được (từ RDS) nhưng không ghi được. Với todo API, như vậy là chấp nhận được. Với hệ thống thật, đây là lúc bạn bật chế độ bảo trì, hoặc chọn một khung giờ ít người dùng.

Để đo ảnh hưởng tới người dùng, tôi chạy song song `watch-api.sh` (GET mỗi giây) và `watch-write.sh` (POST mỗi giây) của Bài 29 trong suốt quá trình.

##### 4.3. Ngừng ghi, so LSN, promote

```
# 15:03:09 Bước 1: ngừng ghi vào RDS
$ psql "$RDS" -c "ALTER DATABASE todo SET default_transaction_read_only = on;"
ALTER DATABASE
# 15:03:15 Bước 2: so LSN
$ psql "$RDS" -Atc "select pg_current_wal_lsn();"
0/7C001890
$ psql "$AURORA" -Atc "select pg_last_wal_replay_lsn();"
0/7C001890
$ psql "$RDS" -Atc "select count(*), max(id) from todos;"
29|230
$ psql "$AURORA" -Atc "select count(*), max(id) from todos;"
29|230
```

`ALTER DATABASE ... SET default_transaction_read_only = on` làm mọi **kết nối mới** tới database `todo` mặc định ở chế độ chỉ đọc. Todo API mở một kết nối mới cho mỗi request, nên ngay từ request tiếp theo, mọi câu ghi bị từ chối. App có kết nối giữ lâu (connection pool) thì phải đóng các kết nối cũ, hoặc dừng app. LSN của hai bên bằng nhau và số dòng khớp, nên có thể promote:

```bash
aws rds promote-read-replica-db-cluster --db-cluster-identifier todo-aurora --query "DBCluster.Status"
```

```
"available"
```

Lệnh trả về ngay. Theo dõi trường `ReplicationSourceIdentifier` của cluster: khi nó thành `None`, cluster đã độc lập.

```
15:03:23 available	arn:aws:rds:ap-southeast-1:111122223333:db:todo-db-tf
15:04:37 available	None
```

```
2026-12-13T08:04:30.272000+00:00	Promoted Read Replica cluster to a stand-alone database cluster.
```

Promote mất khoảng 74 giây.

##### 4.4. Bỏ chế độ chỉ đọc trên Aurora

```
$ psql "$AURORA" -c "show default_transaction_read_only;" -c "select pg_is_in_recovery();"
 default_transaction_read_only 
-------------------------------
 on
(1 row)

 pg_is_in_recovery 
-------------------
 f
(1 row)

$ psql "$AURORA" -c "set default_transaction_read_only = off;" -c "alter database todo reset default_transaction_read_only;"
SET
ALTER DATABASE
```

`pg_is_in_recovery()` là `f`: Aurora đã là database ghi được. Nhưng `default_transaction_read_only` vẫn là `on`, vì lệnh `ALTER DATABASE` ở bước 1 là một thay đổi trong catalog của PostgreSQL và đã được chép sang như mọi thay đổi khác. Nếu quên bước này, app chuyển sang Aurora sẽ gặp đúng lỗi của mục 4.2. Lệnh `set` đầu tiên tắt chế độ chỉ đọc cho phiên hiện tại, để lệnh `alter database ... reset` được phép chạy.

##### 4.5. Chuyển app

Trong `infra/asg/terraform.tfvars`, đổi `db_host` sang cluster endpoint của Aurora (output `aurora_endpoint`). Secret giữ nguyên, vì Aurora dùng cùng master user và mật khẩu với RDS. Plan chỉ sửa launch template và Auto Scaling Group; `apply` kích hoạt instance refresh, xong sau 341 giây.

Kết quả của hai script theo dõi:

```
# GET (watch-api.sh)
15:02:47 200
200: 1011, lỗi: 0

# POST (watch-write.sh), rút gọn
15:02:47 201
15:03:10 503
15:06:19 201
15:06:22 503
15:06:23 201
... (201 và 503 xen kẽ)
15:07:15 503
15:07:16 201
201: 833, lỗi: 185
```

Câu đọc không lỗi lần nào trong suốt 20 phút theo dõi. Câu ghi lỗi liên tục từ 15:03:10 (bước 1) tới 15:06:19, khi máy app mới đầu tiên, đã trỏ tới Aurora, vào phục vụ. Trong khoảng một phút tiếp theo, ALB chia request cho cả máy mới (ghi được) lẫn máy cũ (vẫn trỏ tới RDS đang chỉ đọc), nên kết quả xen kẽ; từ 15:07:16, mọi câu ghi đều thành công. Tổng cộng, app không ghi được khoảng 4 phút. Phần lớn thời gian đó là chờ instance refresh; promote chỉ chiếm khoảng một phút.

Từ lúc này, `todo-db-tf` không còn được dùng. Nó vẫn ở chế độ chỉ đọc, và tôi giữ nó thêm một thời gian như một bản dự phòng, phòng khi phải quay lại.

Cuối cùng, đưa code Terraform về khớp với thực tế: đặt `aurora_replicate = false` trong `infra/db/terraform.tfvars`. `plan` không báo thay đổi nào cho `replication_source_identifier`, vì AWS đã tự xoá trường này khi promote. Plan có báo `seconds_until_auto_pause = 0 -> 300`: khi `min_capacity` lớn hơn 0, AWS không lưu giá trị này. Đó là lý do `aurora.tf` chỉ đặt nó khi min là 0. Sau khi sửa, `plan` trả về `No changes`.

#### 5. Reader, endpoint và failover

Cluster mới chỉ có một instance. Nếu nó hỏng, Aurora phải dựng một instance mới, mất vài phút. Phần này thêm một reader ở AZ khác, cho app đọc từ đó, rồi đo failover.

##### 5.1. Thêm reader

Đặt `aurora_instances = 2` trong `terraform.tfvars`:

```
  # aws_rds_cluster_instance.aurora[1] will be created
Plan: 1 to add, 0 to change, 0 to destroy.
```

```
aws_rds_cluster_instance.aurora[1]: Creation complete after 5m57s [id=todo-aurora-2]
```

Khoảng 6 phút, so với 10 phút để tạo một read replica RDS ở Bài 29. Reader của Aurora không phải chép dữ liệu: nó chỉ cần khởi động và gắn vào cluster volume có sẵn. Vì vậy, thời gian tạo reader không phụ thuộc nhiều vào dung lượng dữ liệu, trong khi read replica RDS phải chép toàn bộ ổ.

![Related: todo-aurora (Available, Regional cluster, Aurora PostgreSQL, 2 instances), bên dưới là todo-aurora-1 (Reader instance) và todo-aurora-2 (Writer instance)]({{ site.baseurl }}/assets/images/post_253/console-04-cluster-related.jpg)

Trang chi tiết của cluster hiện cluster và các instance của nó dưới dạng cây. Hình được chụp sau phép thử failover ở mục 5.3, nên `todo-aurora-2` đang là writer.

##### 5.2. Các endpoint

```bash
aws rds describe-db-instances --filters Name=db-cluster-id,Values=todo-aurora \
  --query "DBInstances[].[DBInstanceIdentifier,AvailabilityZone,DBInstanceClass]" --output text
for h in todo-aurora.cluster- todo-aurora.cluster-ro-; do
  echo "$h: $(dig +short ${h}cx5xaf1mibdu.ap-southeast-1.rds.amazonaws.com | tr '\n' ' ')"
done
```

```
todo-aurora-1	ap-southeast-1a	db.serverless
todo-aurora-2	ap-southeast-1b	db.serverless
todo-aurora.cluster-: todo-aurora-1.cx5xaf1mibdu.ap-southeast-1.rds.amazonaws.com. 10.0.10.243
todo-aurora.cluster-ro-: todo-aurora-2.cx5xaf1mibdu.ap-southeast-1.rds.amazonaws.com. 10.0.11.50
```

Hai instance nằm ở hai AZ khác nhau: Terraform không chỉ định AZ, và Aurora đặt reader vào AZ còn lại. Cả hai endpoint của cluster đều là bản ghi CNAME trỏ tới endpoint của một instance:

- **Cluster endpoint** (`todo-aurora.cluster-...`): luôn trỏ tới writer. App gửi mọi câu ghi tới đây.
- **Reader endpoint** (`todo-aurora.cluster-ro-...`): trỏ tới một reader. Khi có nhiều reader, mỗi lần tra DNS có thể trả về một reader khác, nên tải đọc được chia ở mức **kết nối**, không phải ở mức từng câu truy vấn. Khi cluster không có reader nào, endpoint này trỏ tới writer.
- **Instance endpoint** (`todo-aurora-1.…`): một instance cụ thể. Ít khi dùng trong app, vì instance đổi vai khi failover.
- **Custom endpoint**: một nhóm instance do bạn chọn, ví dụ hai reader cỡ lớn dành riêng cho báo cáo.

Thêm reader endpoint vào app: đặt `db_read_host` trong `infra/asg/terraform.tfvars` thành `todo-aurora.cluster-ro-cx5xaf1mibdu.ap-southeast-1.rds.amazonaws.com`, rồi `apply`. Đây là cùng biến `db_read_host` của Bài 29. Instance refresh xong sau 373 giây.

##### 5.3. Failover

Chạy `watch-api.sh` (GET, giờ đọc từ reader) và `watch-write.sh` (POST, ghi vào writer) cùng lúc, rồi yêu cầu failover:

```bash
aws rds failover-db-cluster --db-cluster-identifier todo-aurora --query "DBCluster.Status"
```

```
"available"
```

Lệnh được gửi lúc 15:29:54. Kết quả:

```
# GET
15:29:34 200
15:30:07 503
15:30:16 200
200: 116, lỗi: 7
# POST
15:29:34 201
15:30:10 503
15:30:16 201
201: 123, lỗi: 4
```

Sự kiện của cluster và các instance:

```
2026-12-13T08:30:06.354000+00:00	Started cross AZ failover to DB instance: todo-aurora-2
2026-12-13T08:30:15.380000+00:00	todo-aurora-2	DB instance restarted
2026-12-13T08:30:17.203000+00:00	todo-aurora-1	A new writer was promoted. Restarting database as a reader.
2026-12-13T08:30:18.099000+00:00	Completed customer initiated failover to DB instance: todo-aurora-2
2026-12-13T08:30:29.078000+00:00	todo-aurora-1	DB instance restarted
```

Failover bắt đầu khoảng 12 giây sau lệnh, và tự nó mất 12 giây (08:30:06 tới 08:30:18). Câu ghi lỗi trong khoảng 6 giây (4 request), câu đọc lỗi trong khoảng 9 giây (7 request). Câu đọc cũng bị ảnh hưởng vì cả hai instance đều khởi động lại: reader được nâng thành writer, còn writer cũ khởi động lại làm reader.

So với Bài 29:

| | RDS Multi-AZ (Bài 29) | Aurora, một reader |
|---|---|---|
| Thời gian failover theo sự kiện | 35 giây | 12 giây |
| Câu ghi lỗi | khoảng 12 giây, 10 request | khoảng 6 giây, 4 request |
| Câu đọc trong lúc failover | Lỗi cùng câu ghi (chỉ có một máy) | Lỗi khoảng 9 giây |
| Máy dự phòng có phục vụ trước đó không | Không, standby chỉ chờ | Có, reader phục vụ câu đọc |

Cả hai database của lab đều nhỏ và rảnh, nên con số tuyệt đối không nói được nhiều. Điểm đáng nhớ là cơ chế: Aurora không phải chờ ổ của máy dự phòng bắt kịp, vì mọi instance dùng chung một volume, nên failover thường nhanh hơn; và reader không ngồi không như standby, mà phục vụ câu đọc. Trong bảng `describe-events` còn có dòng `The parameter max_wal_senders was set to a value incompatible with replication. It has been adjusted from 10 to 20.` sau mỗi lần khởi động: Aurora tự chỉnh tham số này, không cần làm gì.

#### 6. Serverless v2: ACU tăng giảm và tự tạm dừng

##### 6.1. Xem ACU qua CloudWatch

Mỗi instance Serverless v2 gửi metric `ServerlessDatabaseCapacity`: số ACU đang dùng. Đây là con số quyết định hoá đơn, vì mỗi ACU-giờ giá 0,20 USD.

```bash
aws cloudwatch get-metric-statistics --namespace AWS/RDS --metric-name ServerlessDatabaseCapacity \
  --dimensions Name=DBInstanceIdentifier,Value=todo-aurora-1 \
  --start-time 2026-12-13T07:57:00Z --end-time 2026-12-13T08:17:00Z --period 300 \
  --statistics Average Maximum --query "sort_by(Datapoints,&Timestamp)[].[Timestamp,Average,Maximum]" --output text
```

```
2026-12-13T14:57:00+07:00	1.7777777777777777	2.0
2026-12-13T15:02:00+07:00	1.5166666666666666	2.0
2026-12-13T15:07:00+07:00	0.5566666666666666	1.5
2026-12-13T15:12:00+07:00	0.5	0.5
```

Ngay sau khi tạo, trong lúc nhận dữ liệu và promote, writer chạy gần mức tối đa 2 ACU. Khi không còn việc gì, nó giảm dần về mức tối thiểu 0,5 ACU. Reader mới tạo cũng chạy ở 2 ACU lúc khởi động rồi giảm xuống. Với `min_capacity = 0.5`, cluster hai instance của lab tốn ít nhất 2 × 0,5 × 0,20 = 0,20 USD mỗi giờ, kể cả khi không ai dùng, tức khoảng 146 USD mỗi tháng. Một `db.t4g.micro` Single-AZ ở Bài 28 chỉ khoảng 18 USD mỗi tháng. Serverless v2 không tự động rẻ hơn: nó đáng tiền khi tải lên xuống nhiều, hoặc khi có thể tự tạm dừng.

##### 6.2. Tự tạm dừng ở 0 ACU

Đặt `aurora_min_acu = 0` trong `terraform.tfvars`:

```
  # aws_rds_cluster.aurora[0] will be updated in-place
          ~ min_capacity             = 0.5 -> 0
          ~ seconds_until_auto_pause = 0 -> 300
Plan: 0 to add, 1 to change, 0 to destroy.
```

```
aws_rds_cluster.aurora[0]: Modifications complete after 1m21s [id=todo-aurora]
```

Thay đổi xong lúc 15:33:43. Không ai gọi API sau đó, và ALB health check chỉ gọi `/health` của app, không chạm database. Chạy lại lệnh ở mục 6.1 cho từng instance với `--period 60 --statistics Minimum Maximum`; tôi gộp kết quả của hai instance thành một bảng (giờ địa phương, ACU thấp nhất tới cao nhất trong từng phút):

```
         todo-aurora-1        todo-aurora-2
15:35    1.5 tới 2.0          0.5 tới 1.0
15:36    1.5                  0.5
15:37    1.5                  0.5
15:38    1.5                  0.5
15:39    0.0 tới 1.5          0.0 tới 0.5
15:40    0.0                  0.0
15:41    0.0                  0.0
15:42    0.0                  0.0
```

Cả hai instance về 0 ACU cùng lúc, khoảng 5 phút sau khi đổi cấu hình: reader ở promotion tier 1 tạm dừng và chạy lại cùng writer. Trạng thái của instance vẫn là `available`, và cluster không ghi sự kiện nào; chỉ metric cho thấy nó đã dừng. Lúc này cluster chỉ tốn tiền lưu trữ.

AWS liệt kê nhiều trường hợp instance **không** tự tạm dừng, đáng nhớ nhất là:

- Còn một kết nối do người dùng mở, kể cả kết nối đang rảnh. App giữ connection pool sẽ không bao giờ để database dừng.
- Có RDS Proxy phía trước, vì proxy luôn giữ kết nối tới mọi instance.
- Cluster là nguồn của logical replication, hoặc thuộc một Global Database.
- Cluster có instance provisioned.

##### 6.3. Thức dậy mất bao lâu

Request đầu tiên tới app sau khi cluster đã dừng:

```
$ curl -s -o /dev/null -w "%{http_code} %{time_total}s\n" https://todo.example.com/api/todos
503 3.367139s
503 3.215157s
503 3.183327s
```

Cả ba lần đều 503 sau khoảng 3 giây, vì app đặt `connect_timeout=3` khi kết nối tới database (Bài 28, mục 7.1). Để biết database cần bao lâu để thức dậy, đo bằng `psql` với thời gian chờ dài hơn, khi cả hai instance đang ở 0 ACU:

```
# 16:52:36, cả hai instance đang ở 0 ACU. CLUSTER có connect_timeout=60
$ psql "$CLUSTER" -Atc "select count(*) from todos;"
966
(15,1 giây)
$ psql "$CLUSTER" -Atc "select count(*) from todos;"
966
(1,3 giây)
```

Thời gian trong ngoặc được đo bằng đồng hồ của script, từ lúc gọi `psql` tới lúc nó kết thúc. Con số 966 dòng gồm cả các dòng mà `watch-write.sh` tạo ra trong lúc chuyển đổi và failover; chúng được xoá ở phần dọn tài nguyên.

Lần đầu mất 15,1 giây; lần sau chỉ 1,3 giây (phần lớn là thời gian đi qua đường chuyển cổng). Con số 15 giây khớp với mức AWS công bố; nếu instance đã dừng quá 24 giờ, AWS cho biết có thể mất 30 giây hoặc hơn.

Đây là cái giá của `min_capacity = 0`. Với todo API, người dùng đầu tiên sau một khoảng nghỉ sẽ thấy lỗi, trừ khi app chờ lâu hơn (tăng `connect_timeout` lên khoảng 30 giây) hoặc tự thử lại. Vì vậy, min 0 hợp với môi trường dev, test, demo, công cụ nội bộ ít người dùng; app phục vụ người dùng thật nên đặt min từ 0,5 trở lên.

#### 7. Global Database và cách chọn giữa Aurora và RDS

##### 7.1. Aurora Global Database

Mọi thứ ở trên đều nằm trong một region. Nếu cả region Singapore gặp sự cố, cluster của lab cũng ngừng. **Aurora Global Database** giải quyết trường hợp đó: một cluster **primary** ở một region nhận mọi câu ghi, và tối đa vài cluster **secondary** ở các region khác nhận bản sao. Việc chép dữ liệu do tầng lưu trữ của Aurora làm, không đi qua engine PostgreSQL, nên độ trễ thường dưới một giây và không làm chậm writer.

| | Cross-region read replica (RDS, Bài 29) | Aurora Global Database |
|---|---|---|
| Cách chép | Replication của engine, qua kết nối database | Tầng lưu trữ của Aurora chép thẳng sang region khác |
| Độ trễ thường gặp | Vài giây, tăng khi máy chính bận | Dưới một giây |
| Region phụ đọc được không | Có | Có, cluster secondary có reader riêng |
| Chuyển region khi có sự cố | Promote replica, đổi endpoint của app | **Failover** (khi region chính hỏng, chấp nhận mất vài giây dữ liệu) hoặc **switchover** (chủ động, không mất dữ liệu), thường trong vài phút |
| Ghi ở region phụ | Không | Có thể bật **write forwarding**: câu ghi ở region phụ được chuyển về primary |

Lab của bài không tạo Global Database, vì nó cần một cluster thứ hai ở một region khác, cùng VPC và Security Group ở đó. Điều cần nhớ cho đề thi: khi đề nói "RPO tính bằng giây, RTO tính bằng phút, khi cả region gặp sự cố, database quan hệ", câu trả lời thường là Aurora Global Database. Mục 6.2 cũng đã nêu một hệ quả: instance trong cluster primary của Global Database không tự tạm dừng.

##### 7.2. Khi nào chọn Aurora

Sau hai bài về RDS và một bài về Aurora, đây là cách tôi chọn:

| Tình huống | Nên chọn |
|---|---|
| App nhỏ, tải đều, cần một database PostgreSQL đáng tin với chi phí thấp | RDS, Multi-AZ khi lên production |
| Cần failover nhanh, nhiều replica đọc với độ trễ thấp | Aurora với một hoặc vài reader |
| Tải lên xuống thất thường, hoặc chưa biết trước | Aurora Serverless v2 |
| Môi trường dev, test, công cụ nội bộ ít người dùng | Aurora Serverless v2 với min 0, chấp nhận lần gọi đầu chậm khoảng 15 giây |
| Dữ liệu lớn, tăng nhanh, không muốn tự quản lý dung lượng ổ | Aurora (cluster volume tự tăng) |
| Cần chạy nhiều region với RPO tính bằng giây | Aurora Global Database |
| Cần engine mà Aurora không có (MariaDB, Oracle, SQL Server, Db2) | RDS; Aurora chỉ tương thích MySQL và PostgreSQL |

#### 8. Kiểm tra

##### 8.1. Đọc lại cấu hình

| Thành phần | Cấu hình | Vì sao |
|---|---|---|
| `todo-aurora` | Aurora PostgreSQL 18.3, Aurora Standard, backup 7 ngày | Cluster volume sáu bản sao trên ba AZ; chưa cần I/O-Optimized |
| `todo-aurora-1`, `todo-aurora-2` | `db.serverless`, hai AZ, promotion tier 1 | Reader thay writer khi lỗi; tăng giảm ACU cùng writer |
| Serverless v2 | 0 tới 2 ACU, tạm dừng sau 5 phút | Lab gần như không có tải; trần 2 ACU giới hạn chi phí |
| App | Ghi qua cluster endpoint, đọc qua reader endpoint, cùng secret với RDS | Aurora được promote từ replica nên giữ master user và mật khẩu |
| `todo-db-tf` | Vẫn chạy, chỉ đọc | Bản dự phòng sau khi chuyển đổi; xoá khi chắc chắn không cần quay lại |

##### 8.2. Chạy script kiểm tra

```bash
#!/bin/bash
# Kiểm tra lab Bài 30. Dùng: DOMAIN=example.com bash check-30.sh
D=${DOMAIN:?}; pass=0; fail=0
ok()  { echo "PASS  $1"; pass=$((pass+1)); }
bad() { echo "FAIL  $1"; fail=$((fail+1)); }

c=$(aws rds describe-db-clusters --db-cluster-identifier todo-aurora --query "DBClusters[0].[Status,Engine,EngineVersion,ReplicationSourceIdentifier]" --output text)
[[ "$c" == "available	aurora-postgresql	18.3	None" ]] && ok "1. cluster available, aurora-postgresql 18.3, không còn là replica" || bad "1. cluster: $c"

n=$(aws rds describe-db-instances --filters Name=db-cluster-id,Values=todo-aurora --query "length(DBInstances[?DBInstanceClass=='db.serverless'])")
w=$(aws rds describe-db-clusters --db-cluster-identifier todo-aurora --query "length(DBClusters[0].DBClusterMembers[?IsClusterWriter])")
[[ "$n" == 2 && "$w" == 1 ]] && ok "2. hai instance db.serverless, một writer" || bad "2. $n instance serverless, $w writer"

s=$(aws rds describe-db-clusters --db-cluster-identifier todo-aurora --query "DBClusters[0].ServerlessV2ScalingConfiguration.[MinCapacity,MaxCapacity,SecondsUntilAutoPause]" --output text)
[[ "$s" == "0.0	2.0	300" ]] && ok "3. Serverless v2: 0 tới 2 ACU, tự dừng sau 300 giây" || bad "3. scaling: $s"

writer=$(aws rds describe-db-clusters --db-cluster-identifier todo-aurora --query "DBClusters[0].DBClusterMembers[?IsClusterWriter].DBInstanceIdentifier" --output text)
cname=$(dig +short todo-aurora.cluster-cx5xaf1mibdu.ap-southeast-1.rds.amazonaws.com | head -1)
[[ "$cname" == "$writer."* ]] && ok "4. cluster endpoint trỏ tới writer $writer" || bad "4. cluster endpoint: $cname, writer: $writer"

# Cluster có thể đang tạm dừng: thử lại tới 60 giây
title="check-30 $(date +%s)"
for i in $(seq 1 12); do
  code=$(curl -s -o /dev/null -w "%{http_code}" -X POST https://todo.$D/api/todos \
    -H "Content-Type: application/json" -d "{\"title\": \"$title\"}")
  [ "$code" = 201 ] && break; sleep 5
done
[ "$code" = 201 ] && ok "5. POST qua cluster endpoint: 201 (lần thử $i)" || bad "5. POST: $code"

curl -s https://todo.$D/api/todos | grep -q "$title" && ok "6. reader endpoint thấy todo vừa ghi" || bad "6. không thấy todo vừa ghi"

echo "Kết quả: $pass PASS, $fail FAIL"
```

```
PASS  1. cluster available, aurora-postgresql 18.3, không còn là replica
PASS  2. hai instance db.serverless, một writer
PASS  3. Serverless v2: 0 tới 2 ACU, tự dừng sau 300 giây
PASS  4. cluster endpoint trỏ tới writer todo-aurora-2
PASS  5. POST qua cluster endpoint: 201 (lần thử 1)
PASS  6. reader endpoint thấy todo vừa ghi
Kết quả: 6 PASS, 0 FAIL
```

Lần chạy này, cluster vừa được đánh thức bởi phép đo ở mục 6.3, nên câu ghi thành công ngay lần đầu. Khi cluster đang dừng, vòng thử lại ở kiểm tra 5 sẽ cần vài lần.

#### Dọn tài nguyên

Bài 31 đặt một lớp cache trước todo API, và app vẫn dùng cluster Aurora này, nên tôi giữ cluster lại. Với min 0 ACU, cluster chỉ tốn tiền khi có request, cộng tiền lưu trữ. Dọn những thứ chỉ phục vụ phép thử:

```bash
psql "$CLUSTER" -c "delete from todos where title in ('watch-write','x');"
```

```
DELETE 956
```

`todo-db-tf` vẫn chạy ở chế độ chỉ đọc, giá khoảng 0,025 USD mỗi giờ. Với hệ thống thật, giữ database cũ thêm vài ngày tới vài tuần, tới khi chắc không cần quay lại, rồi chụp một snapshot cuối và xoá. Trong lab, nó được xoá cùng cả stack `infra/db` ở cuối Bài 31.

Nếu dừng series ở đây, xoá toàn bộ stack `infra/db` bằng `terraform destroy`: cluster Aurora, hai instance, `todo-db-tf`, secret và interface endpoint. Cluster có `skip_final_snapshot = true`, nên không để lại snapshot nào; với dữ liệu thật, hãy đặt `false` để Aurora chụp một snapshot cuối trước khi xoá.

#### Tóm tắt

- **Aurora** giữ engine PostgreSQL hoặc MySQL nhưng thay phần lưu trữ: một **cluster volume** dùng chung, **sáu bản sao trên ba AZ**, tự tăng theo dữ liệu, kể cả khi cluster chỉ có một instance.
- Cluster gồm một **writer** và tối đa 15 **reader**, tất cả đọc cùng một volume. Thêm reader không phải chép dữ liệu (lab: khoảng 6 phút).
- **Cluster endpoint** luôn trỏ tới writer, **reader endpoint** chia kết nối cho các reader, **custom endpoint** cho một nhóm instance chọn sẵn.
- Failover chuyển một reader thành writer; trong lab mất khoảng 12 giây theo sự kiện, câu ghi lỗi khoảng 6 giây. `promotion_tier` quyết định reader nào được chọn.
- **Serverless v2** (`db.serverless`) tăng giảm theo **ACU** (khoảng 2 GiB bộ nhớ mỗi ACU, 0,20 USD mỗi ACU-giờ ở Singapore). Min 0 cho phép **tự tạm dừng**; thức dậy mất khoảng 15 giây, nên app cần thời gian chờ kết nối đủ dài.
- Instance không tự tạm dừng khi còn kết nối mở, có RDS Proxy, thuộc Global Database, hoặc cluster có instance provisioned.
- **Aurora Standard** tính tiền theo I/O; **I/O-Optimized** không tính tiền I/O nhưng instance và lưu trữ đắt hơn; console chọn sẵn I/O-Optimized.
- Chuyển từ RDS PostgreSQL sang Aurora: tạo **Aurora read replica**, chờ bắt kịp, **ngừng ghi**, so LSN, **promote**, rồi chuyển app. Thiết lập chỉ đọc ở nguồn cũng được chép sang và phải bỏ đi sau khi promote.
- **Global Database**: cluster secondary ở region khác, độ trễ thường dưới một giây, chuyển region trong vài phút.
- Aurora không tự động rẻ hơn RDS: cluster hai instance ở 0,5 ACU tốn khoảng 146 USD mỗi tháng, so với khoảng 18 USD của một `db.t4g.micro`.

#### Góc ôn thi SAA

| Đề nói | Nghĩ ngay tới |
|---|---|
| "Database quan hệ, failover nhanh, tới 15 read replica độ trễ thấp" | **Aurora** với Aurora Replica |
| "Dữ liệu sáu bản sao trên ba AZ" | **Aurora** cluster volume |
| "Tải không đoán trước được, muốn tự co giãn sức xử lý" | **Aurora Serverless v2** |
| "Database cho môi trường dev chỉ dùng vài giờ mỗi ngày, tối thiểu chi phí" | Serverless v2 với **min 0 ACU** (tự tạm dừng) |
| "App cần gửi câu đọc tới các replica, câu ghi tới máy chính" | **Reader endpoint** và **cluster endpoint** |
| "Nhóm replica cỡ lớn chỉ dành cho báo cáo" | **Custom endpoint** |
| "Database toàn cầu, đọc độ trễ thấp ở nhiều region, RPO tính bằng giây khi mất cả region" | **Aurora Global Database** |
| "Chuyển RDS PostgreSQL sang Aurora với ít downtime" | **Aurora read replica**, rồi promote |
| "Chi phí I/O chiếm phần lớn hoá đơn Aurora" | **Aurora I/O-Optimized** |
| "Chọn reader nào thay writer khi failover" | **Promotion tier** (failover priority) |

#### Câu hỏi ôn tập

**Câu 1.** Một công ty chạy RDS for PostgreSQL Multi-AZ với 5 read replica. Replica thường chậm vài giây khi tải ghi cao, và failover mất hơn một phút. Họ muốn giảm cả hai mà không đổi code truy vấn. Nên làm gì?

- A. Tăng cỡ máy của các read replica.
- B. Chuyển sang Amazon Aurora PostgreSQL với các Aurora Replica.
- C. Đặt RDS Proxy trước database.
- D. Chuyển sang Amazon DynamoDB.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Aurora Replica đọc chung cluster volume với writer nên độ trễ thường dưới 100 ms, và failover chuyển một replica thành writer, thường nhanh hơn Multi-AZ của RDS (mục 1, 5.3). Aurora tương thích PostgreSQL nên không đổi code truy vấn. A có thể giảm lag một phần nhưng không đổi cơ chế. C giúp kết nối khi failover nhưng không giảm lag. D đòi viết lại toàn bộ tầng dữ liệu.
</details>

**Câu 2.** Một đội phát triển cần database PostgreSQL cho môi trường test, chỉ dùng trong giờ làm việc, đôi khi bỏ không cả tuần. Họ muốn trả ít nhất có thể mà không phải tự bật tắt database. Nên chọn gì?

- A. RDS for PostgreSQL `db.t4g.micro`, dừng bằng tay mỗi tối.
- B. Aurora PostgreSQL Serverless v2 với minimum capacity 0 ACU.
- C. Aurora PostgreSQL provisioned `db.r7g.large` với Reserved Instance.
- D. Aurora PostgreSQL Serverless v2 với minimum capacity 2 ACU.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Với min 0, instance tự tạm dừng khi không có kết nối và chỉ tính tiền lưu trữ; kết nối đầu tiên tự đánh thức nó (mục 6.2). A đòi bật tắt bằng tay, và RDS tự bật lại sau 7 ngày dừng. C và D tính tiền liên tục.
</details>

**Câu 3.** Một app dùng Aurora PostgreSQL có một writer và ba reader. Toàn bộ câu truy vấn hiện gửi tới cluster endpoint, khiến writer quá tải trong khi reader gần như rảnh. Cách sửa đơn giản nhất là gì?

- A. Thêm reader thứ tư.
- B. Gửi các câu đọc tới reader endpoint, giữ câu ghi ở cluster endpoint.
- C. Tăng cỡ máy của writer.
- D. Bật Multi-AZ cho cluster.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Cluster endpoint luôn trỏ tới writer; reader endpoint chia kết nối cho các reader (mục 5.2). A không giúp vì không ai gửi truy vấn tới reader. C tốn tiền mà vẫn bỏ phí ba reader. D không liên quan: các reader đã nằm ở nhiều AZ.
</details>

**Câu 4.** Một công ty tài chính cần database quan hệ phục vụ người dùng ở Singapore và Frankfurt. Đọc ở Frankfurt phải có độ trễ thấp. Nếu cả region Singapore gặp sự cố, họ chỉ chấp nhận mất vài giây dữ liệu và phải chạy lại trong vài phút. Nên dùng gì?

- A. RDS Multi-AZ ở Singapore.
- B. Aurora Global Database, primary ở Singapore, secondary ở Frankfurt.
- C. Aurora ở Singapore với snapshot chép sang Frankfurt mỗi giờ.
- D. Hai database RDS độc lập, app ghi vào cả hai.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Global Database chép ở tầng lưu trữ với độ trễ thường dưới một giây, cluster secondary phục vụ câu đọc tại Frankfurt, và failover sang region khác trong vài phút (mục 7.1). A chỉ bảo vệ trong một region. C có RPO tới một giờ. D khiến app phải tự giải quyết dữ liệu lệch nhau giữa hai nơi.
</details>

**Câu 5.** Một kỹ sư chuyển RDS for PostgreSQL sang Aurora bằng Aurora read replica. Sau khi promote và chuyển app sang cluster endpoint, máy app mới báo lỗi "cannot execute CREATE TABLE in a read-only transaction". Nguyên nhân có khả năng nhất là gì?

- A. App vẫn trỏ tới reader endpoint.
- B. Thiết lập `default_transaction_read_only` đặt ở database nguồn để ngừng ghi đã được chép sang Aurora và chưa được bỏ.
- C. Cluster chưa promote xong.
- D. Security Group của Aurora chặn cổng 5432.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Lệnh `ALTER DATABASE ... SET default_transaction_read_only = on` là một thay đổi trong catalog, được chép sang Aurora như mọi thay đổi khác; sau khi promote phải `RESET` nó (mục 4.4). A và C cũng gây lỗi chỉ đọc, nhưng đề đã nói app dùng cluster endpoint sau khi promote. D sẽ gây lỗi kết nối, không phải lỗi chỉ đọc.
</details>

Todo API giờ đã có một database bền và tự co giãn. Nhưng mỗi lần tải danh sách, app vẫn truy vấn database, kể cả khi dữ liệu không đổi. Bài 31 sẽ thêm **Amazon ElastiCache** (engine Valkey) để cache danh sách todo trong bộ nhớ, đo xem request nhanh hơn bao nhiêu, và dùng nó để lưu session.
