---
layout: post
title:  "255. AWS cho backend developer (Bài 32: DynamoDB phần 1: table, partition key và sort key, capacity, Query và Scan, LSI và GSI)."
date:   2026-11-30 13:10:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, DynamoDB, NoSQL, Partition Key, GSI, LSI, Terraform]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 32
---
Bốn bài vừa qua, todo API dùng PostgreSQL: RDS, rồi Aurora, rồi thêm cache. Database quan hệ mạnh và quen thuộc, nhưng đi kèm những việc phải lo: chọn cỡ instance, giữ kết nối, đặt nó trong VPC, failover, nâng version. Nhiều API chỉ cần lưu và lấy dữ liệu theo vài cách cố định, ví dụ "mọi todo của người này" hay "todo có id này", và không cần JOIN hay câu truy vấn tuỳ ý.

**Amazon DynamoDB** là database key-value và document của AWS dành cho trường hợp đó. Không có server để chọn cỡ, không có kết nối để giữ: app gọi DynamoDB bằng HTTPS, ký bằng IAM như mọi API khác của AWS, và trả tiền theo số lần đọc ghi. Đổi lại, bạn phải thiết kế bảng theo cách app sẽ đọc dữ liệu, ngay từ đầu.

Bài này chuyển todo API sang DynamoDB. Ta đi từ khái niệm (partition key, sort key, capacity), qua form tạo bảng trên console, tạo bảng bằng Terraform, rồi đo bằng CLI: mỗi lần đọc ghi tốn bao nhiêu, Query khác Scan thế nào, LSI và GSI dùng ra sao, và chuyện gì xảy ra khi bảng provisioned bị dồn quá sức.

> **Trong bài này**
> - **Bạn sẽ làm được:** hiểu table, item, attribute, partition key, sort key; thiết kế khoá từ access pattern; tính RCU và WCU; chọn giữa on-demand và provisioned; tạo bảng có LSI và GSI bằng Terraform; cho app trong subnet private gọi DynamoDB qua gateway endpoint; đọc ghi bằng CLI, đo capacity của từng lệnh; so sánh Query và Scan; thấy throttle trên bảng provisioned.
> - **Thời gian:** khoảng 1,5 giờ, phần lớn là dựng lại ALB, máy app và CloudFront (khoảng 7 phút).
> - **Chi phí:** phần DynamoDB của cả bài dưới 0,01 USD (on-demand ở Singapore: 0,71 USD mỗi triệu lần ghi, 0,1425 USD mỗi triệu lần đọc, 25 GB lưu trữ đầu tiên miễn phí). ALB và hai máy app khoảng 0,05 USD mỗi giờ. Bài 33 dùng tiếp tất cả, nên chưa xoá.
> - **Cần có:** stack `infra/network`, và code các stack `infra/asg`, `infra/web` từ các bài trước (bài này apply lại). Stack database và cache của Bài 28 tới 31 đã xoá; todo API không cần chúng nữa.
> - **Đề thi SAA-C03:** thuộc D3 (hiệu năng) và D4 (chi phí). Đề hay hỏi: khi nào chọn DynamoDB thay cho RDS, chọn partition key, on-demand hay provisioned, Query hay Scan, LSI hay GSI, strongly hay eventually consistent.

> **Thuật ngữ trong bài**
> - **Table, item, attribute**: bảng, một bản ghi trong bảng, và một trường của bản ghi. Ngoài khoá chính, mỗi item có thể có các attribute khác nhau.
> - **Partition key**: phần bắt buộc của khoá chính. DynamoDB băm giá trị này để chọn **partition** (một phần lưu trữ vật lý) chứa item.
> - **Sort key**: phần tuỳ chọn của khoá chính. Các item cùng partition key được xếp theo sort key, tạo thành một **item collection**.
> - **RCU / WCU** (read / write capacity unit): đơn vị đo sức đọc và ghi. Ở chế độ on-demand gọi là **RRU / WRU** (request unit).
> - **Throttle**: DynamoDB từ chối request vì vượt quá sức đọc ghi cho phép, trả lỗi `ProvisionedThroughputExceededException`.
> - **LSI / GSI** (local / global secondary index): bảng phụ do DynamoDB tự duy trì, cho phép tìm theo khoá khác khoá chính.
> - **Access pattern**: một cách app đọc hoặc ghi dữ liệu, ví dụ "lấy mọi todo của một người, mới nhất trước".

#### 1. DynamoDB khác PostgreSQL ở đâu

Với PostgreSQL, ta thiết kế bảng theo dữ liệu (chuẩn hoá, khoá ngoại), rồi viết câu `SELECT` nào cũng được, database tự tìm cách chạy. DynamoDB làm ngược lại: nó chỉ tìm nhanh được theo **khoá**. Mọi thao tác nhanh và rẻ đều đi qua khoá chính hoặc khoá của một index; tìm theo attribute khác nghĩa là đọc cả bảng. Vì vậy câu hỏi đầu tiên khi thiết kế bảng DynamoDB không phải "dữ liệu có những gì" mà là "app sẽ hỏi dữ liệu theo những cách nào".

| | PostgreSQL trên RDS/Aurora | DynamoDB |
|---|---|---|
| Kết nối | TCP, đăng nhập bằng user/password, giữ kết nối | HTTPS, mỗi request ký bằng IAM, không có kết nối để giữ |
| Nằm ở đâu | Trong VPC của bạn, có Security Group | Dịch vụ của AWS, ngoài VPC; app trong VPC đi qua endpoint |
| Cỡ | Chọn instance class, ACU | Không chọn; trả theo request hoặc đặt trước capacity |
| Schema | Cố định, đổi bằng `ALTER TABLE` | Chỉ khoá chính là cố định; mỗi item có attribute riêng |
| Truy vấn | SQL tuỳ ý, JOIN, GROUP BY | Lấy theo khoá, Query theo partition key, Scan cả bảng; không JOIN |
| Item lớn nhất | Rất lớn | 400 KB |
| Tính sẵn sàng | Tự bật Multi-AZ, replica | Luôn chép trên ba AZ trong region, không cần cấu hình |

DynamoDB hợp với những API có access pattern rõ và cần chạy ổn định ở bất kỳ quy mô nào: giỏ hàng, session, hồ sơ người dùng, danh sách theo người dùng, đếm, sự kiện. Nó không hợp khi bạn cần báo cáo tuỳ ý, JOIN nhiều bảng, hay chưa biết app sẽ hỏi dữ liệu thế nào.

##### 1.1. Partition key và sort key

Khoá chính của bảng DynamoDB có hai dạng:

- **Chỉ partition key** (simple primary key): mỗi giá trị partition key là một item. Hợp với dữ liệu tra theo id, ví dụ bảng `users` khoá `user_id`.
- **Partition key và sort key** (composite primary key): nhiều item có thể dùng chung partition key, miễn sort key khác nhau. Các item chung partition key nằm cạnh nhau, xếp theo sort key, và có thể đọc cả nhóm bằng một lệnh **Query**.

Với todo API, access pattern chính là "lấy mọi todo của một người, theo thứ tự tạo". Vì vậy bảng `todos` dùng partition key `owner` (người sở hữu) và sort key `todo_id`. Để Query trả về theo thứ tự tạo, `todo_id` bắt đầu bằng thời điểm tạo tính bằng mili giây, cộng sáu ký tự ngẫu nhiên để hai todo tạo cùng một mili giây không trùng nhau, ví dụ `1797177473573-69f433`.

![Bảng todos, LSI và GSI]({{ site.baseurl }}/assets/images/post_255/dynamodb-keys.svg)

Có hai access pattern phụ, mỗi cái cần một index:

- "Todo của một người, xếp theo hạn chót": cùng partition key `owner`, nhưng xếp theo `due` thay vì `todo_id`. Đây là việc của **LSI** (local secondary index): cùng partition key với bảng, sort key khác.
- "Mọi todo hết hạn vào ngày X, của mọi người", ví dụ cho một job gửi nhắc việc chạy mỗi sáng: partition key phải là `due`. Đây là việc của **GSI** (global secondary index): partition key khác hẳn bảng.

Một lưu ý về partition key: mỗi partition chịu được tối đa 3.000 lần đọc và 1.000 lần ghi mỗi giây. Partition key nên có **nhiều giá trị khác nhau và được dùng đều**, để tải trải ra nhiều partition. Todo API lúc này chưa có đăng nhập, nên mọi todo tạo qua API có cùng `owner = public`, tức dồn vào một partition. Với lab thì không sao, nhưng đó là một **hot partition**; Bài 36 sẽ thay `public` bằng id người dùng lấy từ Cognito.

##### 1.2. Capacity: đọc ghi được tính thế nào

DynamoDB đo sức đọc ghi bằng **capacity unit**, và tính tiền theo nó:

| Thao tác | Một đơn vị là | Ghi chú |
|---|---|---|
| Đọc strongly consistent | 1 RCU cho mỗi 4 KB | Luôn thấy lần ghi mới nhất |
| Đọc eventually consistent (mặc định) | 0,5 RCU cho mỗi 4 KB | Có thể thấy bản cũ trong khoảnh khắc ngay sau lần ghi |
| Đọc trong transaction | 2 RCU cho mỗi 4 KB | Bài 33 |
| Ghi | 1 WCU cho mỗi 1 KB | Cả put, update, delete |
| Ghi trong transaction | 2 WCU cho mỗi 1 KB | Bài 33 |

Cỡ item luôn được làm tròn lên: một item 3,5 KB tốn 4 WCU khi ghi, và tốn 0,5 RCU khi đọc eventually consistent (làm tròn lên 4 KB). Với Query, DynamoDB cộng cỡ mọi item đọc được rồi mới làm tròn lên bội số của 4 KB, nên đọc 100 todo nhỏ một lần rẻ hơn nhiều so với 100 lần GetItem.

Hai chi tiết thường bị hiểu nhầm, và mục 5 sẽ đo cả hai: **ProjectionExpression** (chỉ lấy vài attribute) không làm giảm RCU, vì DynamoDB vẫn đọc cả item; **FilterExpression** cũng không, vì nó lọc sau khi đã đọc.

Mỗi index cũng tốn capacity: khi ghi một item vào bảng, DynamoDB phải ghi thêm vào mỗi index có liên quan.

##### 1.3. On-demand hay provisioned

Có hai cách trả tiền cho capacity, gọi là **capacity mode**:

- **On-demand**: không đặt trước gì, trả theo số request. Bảng on-demand mới tạo chịu được tới 4.000 lần ghi và 12.000 lần đọc mỗi giây, và tự tăng ngay lên gấp đôi mức cao nhất từng đạt. Hợp với tải không đoán trước được, tải lên xuống mạnh, bảng mới chưa biết tải, và bảng ít dùng (không dùng thì không trả).
- **Provisioned**: bạn đặt trước số RCU và WCU mỗi giây, trả theo giờ dù dùng hay không. Vượt quá thì bị throttle. **Auto scaling** có thể tự chỉnh số đặt trước theo tải, nhưng chỉnh sau vài phút, không tức thì. Hợp với tải đều và đoán trước được, vì cùng một lượng việc thì rẻ hơn on-demand nhiều.

Giá ở Singapore cho table class Standard, lấy từ AWS Pricing API:

| | On-demand | Provisioned |
|---|---|---|
| Ghi | 0,71 USD mỗi triệu WRU | 0,00074 USD mỗi WCU mỗi giờ |
| Đọc | 0,1425 USD mỗi triệu RRU | 0,000148 USD mỗi RCU mỗi giờ |
| Lưu trữ | 0,285 USD mỗi GB-tháng (25 GB đầu miễn phí) | như bên trái |

Một ví dụ để thấy khác biệt: một WCU đặt trước dùng hết công suất cả tháng ghi được khoảng 2,6 triệu lần, giá khoảng 0,54 USD; cùng số lần ghi đó trên on-demand tốn khoảng 1,87 USD. Nhưng nếu tải chỉ dùng 20% công suất đặt trước, on-demand lại rẻ hơn. Free tier của DynamoDB có 25 WCU và 25 RCU, chỉ áp dụng cho bảng provisioned, và 25 GB lưu trữ mỗi tháng, áp dụng cho cả hai mode.

Bạn có thể đổi capacity mode sau khi tạo bảng: từ provisioned sang on-demand tối đa bốn lần trong 24 giờ, từ on-demand sang provisioned lúc nào cũng được. Lab dùng on-demand cho bảng chính, và một bảng provisioned nhỏ để thấy throttle ở mục 6.

#### 2. Form tạo bảng trên console

Console là chỗ dễ thấy hết các lựa chọn của một bảng. Tôi đi qua form để đọc từng tham số, rồi bấm Cancel: bảng thật sẽ tạo bằng Terraform ở mục 3.

##### 2.1. Tên và khoá chính

Mở **DynamoDB → Tables → Create table**. Phần đầu chỉ hỏi ba thứ: tên bảng, partition key và sort key (không bắt buộc), mỗi khoá kèm kiểu dữ liệu.

![Tên bảng, partition key và sort key]({{ site.baseurl }}/assets/images/post_255/console-01-keys.jpg)

Kiểu của khoá chỉ có ba lựa chọn: **String**, **Number**, **Binary**. Các attribute khác có thêm Boolean, Null, List, Map và Set, nhưng không cần khai báo trước: DynamoDB là schemaless, chỉ khoá chính (và khoá của index) là cố định. Giá trị partition key dài tối đa 2.048 byte, sort key 1.024 byte.

##### 2.2. Default settings và Customize settings

Phần **Table settings** có hai lựa chọn. **Default settings** tạo bảng ngay với một bảng cấu hình mặc định, kèm cột cho biết cái nào đổi được sau khi tạo:

| Thiết lập | Mặc định | Đổi được sau khi tạo |
|---|---|---|
| Table class | DynamoDB Standard | Có |
| Capacity mode | On-demand | Có |
| Maximum read / write capacity units | Không giới hạn | Có |
| Local secondary indexes | Không có | **Không** |
| Global secondary indexes | Không có | Có |
| Encryption key management | AWS-owned key | Có |
| Deletion protection | Tắt | Có |
| Resource-based policy | Không có | Có |

Dòng quan trọng nhất là LSI: **không đổi được sau khi tạo**. Nếu bảng cần LSI, phải chọn **Customize settings** và tạo nó ngay. Chọn Customize settings mở ra các phần sau.

**Table class** chọn cách tính giá giữa lưu trữ và đọc ghi:

![Table class Standard và Standard-IA]({{ site.baseurl }}/assets/images/post_255/console-02-table-class.jpg)

**Standard-IA** (infrequent access) có giá lưu trữ khoảng 40% của Standard (0,114 so với 0,285 USD mỗi GB-tháng ở Singapore), nhưng đọc ghi đắt hơn khoảng 25%. Nó hợp với bảng lớn mà ít đọc, ví dụ log cũ hay lịch sử đơn hàng, khi tiền lưu trữ chiếm phần lớn hoá đơn.

**Read/write capacity settings** chọn capacity mode. Chọn **Provisioned** thì form hiện thêm phần auto scaling cho đọc và ghi, mặc định bật, tối thiểu 1, tối đa 10, giữ mức dùng quanh 70%:

![Capacity mode Provisioned với auto scaling]({{ site.baseurl }}/assets/images/post_255/console-03-capacity.jpg)

Ở cuối form, console ước tính tiền cho cấu hình provisioned: với 5 RCU và 5 WCU (bảng cộng index), khoảng 3,31 USD mỗi tháng ở Singapore. Với on-demand, phần **Maximum table throughput** cho đặt mức trần đọc ghi, để một lỗi trong code (ví dụ vòng lặp ghi vô hạn) không biến thành hoá đơn lớn.

**Warm throughput** cho "làm nóng" bảng trước một đợt cao điểm biết trước, như ngày mở bán, để bảng chịu được ngay từ đầu mà không phải chờ tự tăng. Mặc định giữ nguyên; tự đặt thì tính thêm tiền.

**Secondary indexes** có hai nút, **Create global index** và **Create local index**. Form tạo LSI hỏi sort key, tên index và **attribute projection**, tức những attribute được chép sang index:

![Form tạo local secondary index]({{ site.baseurl }}/assets/images/post_255/console-04-lsi.jpg)

Projection có ba mức: **All** (chép cả item), **Only keys** (chỉ khoá của bảng và của index), **Include** (khoá cộng vài attribute bạn chọn). Chép càng nhiều thì đọc từ index càng tiện, nhưng index càng tốn chỗ và mỗi lần ghi càng tốn capacity. Form còn có mục **Vector indexes**, tính năng tìm kiếm theo vector mới của DynamoDB, ngoài phạm vi series.

**Encryption at rest** luôn bật, chỉ chọn ai giữ khoá: **AWS-owned key** (miễn phí, mặc định), **AWS managed key** hoặc **Customer managed key** (cả hai nằm trong KMS của tài khoản bạn và tính phí KMS). Bài 35 nói về KMS.

Cuối form là **Deletion protection** (chặn xoá bảng nhầm), **Resource-based policy** (cấp quyền trên bảng cho tài khoản khác) và tag.

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| Table name | Tên bảng, duy nhất trong region của tài khoản | `todos` | Thêm tiền tố môi trường khi chung tài khoản (`prod-todos`) |
| Partition key | Phần bắt buộc của khoá chính, quyết định partition | `owner` (String) | Chọn attribute có nhiều giá trị và được dùng đều |
| Sort key | Phần tuỳ chọn, xếp item trong partition | `todo_id` (String) | Bỏ trống nếu mỗi partition key chỉ có một item |
| Table class | Cách tính giá lưu trữ và đọc ghi | Standard | Standard-IA cho bảng lớn ít đọc |
| Capacity mode | On-demand hay provisioned | On-demand | Provisioned khi tải đều và đoán được |
| Secondary indexes | LSI và GSI | LSI `owner-due`, GSI `due-owner` | Thêm GSI khi có access pattern mới; LSI chỉ tạo được lúc đầu |
| Encryption | Ai giữ khoá mã hoá | AWS-owned key | Customer managed key khi cần tự quản lý, xoay, thu hồi khoá |
| Deletion protection | Chặn xoá bảng | Tắt (để `terraform destroy` được) | Luôn bật cho bảng production |

#### 3. Tạo bảng bằng Terraform

Bảng thật, endpoint và quyền cho app nằm ở ba stack: `infra/dynamodb` (mới), `infra/network` và `infra/asg`.

##### 3.1. Stack infra/dynamodb

`providers.tf` và `variables.tf` giống các stack trước (region, profile, `default_tags`). `main.tf` mô tả bảng:

```hcl
# Bài 32: bảng todo trên DynamoDB.
# Khoá chính gồm partition key "owner" và sort key "todo_id": mọi todo của một
# người nằm chung một partition, xếp theo todo_id (tăng dần theo thời gian tạo).
resource "aws_dynamodb_table" "todos" {
  name         = "todos"
  billing_mode = "PAY_PER_REQUEST" # on-demand: trả theo request, không chọn capacity
  hash_key     = "owner"
  range_key    = "todo_id"

  # Chỉ khai báo những attribute dùng làm khoá (của bảng hoặc của index).
  # Các attribute khác (title, created_at...) không cần khai báo.
  attribute {
    name = "owner"
    type = "S"
  }
  attribute {
    name = "todo_id"
    type = "S"
  }
  attribute {
    name = "due"
    type = "S"
  }

  # LSI: cùng partition key với bảng, sort key khác. Phải tạo cùng lúc với bảng.
  # Dùng để lấy todo của một người theo hạn chót.
  local_secondary_index {
    name            = "owner-due"
    range_key       = "due"
    projection_type = "ALL"
  }

  # GSI: partition key khác hẳn. Dùng để hỏi "những todo nào hết hạn ngày X"
  # trên mọi người dùng, ví dụ cho một job gửi nhắc việc.
  global_secondary_index {
    name = "due-owner"
    # Provider 6.x mô tả khoá của GSI bằng key_schema (hash_key/range_key đã cũ).
    # HASH là partition key, RANGE là sort key.
    key_schema {
      attribute_name = "due"
      key_type       = "HASH"
    }
    key_schema {
      attribute_name = "owner"
      key_type       = "RANGE"
    }
    projection_type    = "INCLUDE"
    non_key_attributes = ["title"]
  }

  deletion_protection_enabled = false # lab: để xoá được bằng terraform destroy

  tags = { Name = "todos" }
}
```

Vài điểm đáng chú ý:

- Khối `attribute` chỉ khai báo những attribute dùng làm khoá, của bảng hoặc của index. Khai báo thêm attribute không dùng làm khoá thì Terraform báo lỗi.
- Provider AWS 6.x mô tả khoá của GSI bằng các khối `key_schema`. Viết kiểu cũ `hash_key`, `range_key` trong GSI vẫn chạy, nhưng `terraform validate` cảnh báo đã lỗi thời.
- GSI dùng projection `INCLUDE` với `title`: job nhắc việc chỉ cần biết ai có todo nào hết hạn, không cần cả item.

```
$ terraform plan -out tfplan
  # aws_dynamodb_table.todos will be created
Plan: 1 to add, 0 to change, 0 to destroy.
$ terraform apply tfplan
aws_dynamodb_table.todos: Creation complete after 29s [id=todos]
Apply complete! Resources: 1 added, 0 changed, 0 destroyed.

Outputs:

table_arn = "arn:aws:dynamodb:ap-southeast-1:111122223333:table/todos"
table_name = "todos"
```

Bảng tạo xong trong khoảng nửa phút. Không có instance nào phải khởi động, nên nhanh hơn nhiều so với RDS hay ElastiCache.

##### 3.2. Gateway endpoint cho DynamoDB

Máy app nằm trong subnet private, không có NAT. Ở Bài 28, để gọi Secrets Manager, ta cần một interface endpoint, tính tiền theo giờ. DynamoDB, giống S3, có **gateway endpoint**: miễn phí, chỉ là một route trong route table. Thêm vào `infra/network/endpoints.tf`:

```hcl
# ---------- Bài 32: gateway endpoint cho DynamoDB: miễn phí như S3 ----------
# Máy app ở subnet private không có NAT; endpoint này cho nó gọi DynamoDB
# mà không đi ra Internet.
resource "aws_vpc_endpoint" "dynamodb" {
  vpc_id            = aws_vpc.main.id
  service_name      = "com.amazonaws.${var.region}.dynamodb"
  vpc_endpoint_type = "Gateway"
  route_table_ids   = [aws_route_table.private.id]
  tags              = { Name = "todo-dynamodb-gateway" }
}
```

Sau khi apply, route table của subnet private có thêm một route tới **prefix list** của DynamoDB (danh sách dải IP của DynamoDB trong region), đi qua endpoint vừa tạo:

```
$ aws ec2 describe-route-tables --filters Name=tag:Name,Values=todo-private-rt --query "RouteTables[0].Routes[].[DestinationCidrBlock || DestinationPrefixListId, GatewayId]" --output text
10.0.0.0/16	local
pl-67a5400e	vpce-02234e0a415f76d6e
pl-6fa54006	vpce-0b157962866eb2d55
$ aws ec2 describe-prefix-lists --query "PrefixLists[?contains(PrefixListName, 'dynamodb')].[PrefixListId,PrefixListName]" --output text
pl-67a5400e	com.amazonaws.ap-southeast-1.dynamodb
pl-8bed08e2	com.amazonaws.ap-southeast-1.ipv6.dynamodb
```

Dòng `pl-6fa54006` là gateway endpoint cho S3 từ Bài 9. Nếu quên endpoint này, app trong subnet private sẽ treo tới khi hết timeout mỗi lần gọi DynamoDB, vì không có đường nào ra ngoài.

##### 3.3. Quyền cho app

App gọi DynamoDB bằng IAM role của máy (Bài 13), nên role đó cần quyền trên bảng. Thêm vào `infra/asg/iam.tf`, chỉ những action app thật sự dùng, chỉ trên bảng `todos` và các index của nó:

```hcl
# Bài 32: quyền trên đúng một bảng DynamoDB và các index của nó.
# Chỉ những action app dùng; không có Scan, không có DeleteTable.
data "aws_caller_identity" "me" {}

locals {
  ddb_table_arn = "arn:aws:dynamodb:${var.region}:${data.aws_caller_identity.me.account_id}:table/${var.ddb_table}"
}

data "aws_iam_policy_document" "ddb" {
  count = var.ddb_table == "" ? 0 : 1
  statement {
    actions   = ["dynamodb:Query", "dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:UpdateItem", "dynamodb:DeleteItem"]
    resources = [local.ddb_table_arn, "${local.ddb_table_arn}/index/*"]
  }
}

resource "aws_iam_role_policy" "ddb" {
  count  = var.ddb_table == "" ? 0 : 1
  name   = "todo-dynamodb"
  role   = aws_iam_role.app.id
  policy = data.aws_iam_policy_document.ddb[0].json
}
```

Không có `dynamodb:Scan`: app không bao giờ cần đọc cả bảng, nên nếu có ai sửa code thành Scan, request sẽ bị từ chối thay vì âm thầm tốn tiền. Không có `dynamodb:*` hay `DeleteTable`.

User data cài thêm `python3-boto3` từ kho của Amazon Linux (đi qua gateway endpoint của S3) và ghi `DDB_TABLE` vào file cấu hình:

```
%{ if ddb_table != "" ~}
DDB_TABLE=${ddb_table}
AWS_REGION=${region}
%{ endif ~}
```

`terraform.tfvars` của `infra/asg` giờ chỉ còn:

```hcl
app_version = "v4"
domain      = "example.com"
ddb_table   = "todos"
```

##### 3.4. Code của app

App có thêm một chế độ lưu trữ: có biến `DDB_TABLE` thì dùng DynamoDB. Phần mới trong `api/app.py`:

```python
# Bài 32: todo nằm trong DynamoDB. Partition key là "owner" (người sở hữu todo),
# sort key là "todo_id". Chưa có đăng nhập nên mọi todo thuộc owner "public";
# Bài 36 sẽ thay bằng id người dùng lấy từ Cognito.
DDB_TABLE = os.environ.get("DDB_TABLE")
OWNER = "public"
DUE = re.compile(r"^\d{4}-\d{2}-\d{2}$")  # hạn chót dạng 2026-12-20

ddb = None
if DDB_TABLE:
    import boto3
    # Dùng client (an toàn khi nhiều thread dùng chung), không dùng boto3.resource.
    ddb = boto3.client("dynamodb", region_name=os.environ.get("AWS_REGION", "ap-southeast-1"))


def new_todo_id():
    # Mili giây lúc tạo + 6 ký tự ngẫu nhiên: sort key tăng dần theo thời gian,
    # nên Query trả todo theo thứ tự tạo, và hai request cùng lúc không trùng id.
    return f"{int(time.time() * 1000):013d}-{uuid.uuid4().hex[:6]}"


def ddb_load():
    todos, kwargs = [], {}
    while True:  # mỗi lần Query trả tối đa 1 MB; còn nữa thì có LastEvaluatedKey
        r = ddb.query(TableName=DDB_TABLE,
                      KeyConditionExpression="#o = :o",
                      ExpressionAttributeNames={"#o": "owner"},
                      ExpressionAttributeValues={":o": {"S": OWNER}}, **kwargs)
        for it in r["Items"]:
            todo = {"id": it["todo_id"]["S"], "title": it["title"]["S"],
                    "created_at": int(it["created_at"]["N"])}
            if "due" in it:
                todo["due"] = it["due"]["S"]
            todos.append(todo)
        if "LastEvaluatedKey" not in r:
            return todos
        kwargs = {"ExclusiveStartKey": r["LastEvaluatedKey"]}


def ddb_add(title, due, created):
    item = {"owner": {"S": OWNER}, "todo_id": {"S": new_todo_id()},
            "title": {"S": title}, "created_at": {"N": str(created)}}
    if due:
        item["due"] = {"S": due}
    # Điều kiện: chỉ ghi khi chưa có item cùng khoá, để không ghi đè nhầm.
    ddb.put_item(TableName=DDB_TABLE, Item=item,
                 ConditionExpression="attribute_not_exists(todo_id)")
    todo = {"id": item["todo_id"]["S"], "title": title, "created_at": created}
    if due:
        todo["due"] = due
    return todo
```

`load()` và `add_todo()` gọi hai hàm này khi có `DDB_TABLE`. `POST /api/todos` nhận thêm `due` (không bắt buộc, dạng `YYYY-MM-DD`). Vài lựa chọn trong code:

- Dùng `boto3.client` chứ không phải `boto3.resource`: client an toàn khi nhiều thread dùng chung, và server của app chạy mỗi request trong một thread.
- `owner` là **reserved word** của DynamoDB, nên trong expression phải gọi nó qua tên thay thế `#o`. Mục 4.4 cho thấy lỗi khi viết thẳng.
- `ConditionExpression="attribute_not_exists(todo_id)"`: PutItem mặc định ghi đè item có cùng khoá; điều kiện này biến nó thành "chỉ tạo mới".
- Vòng lặp theo `LastEvaluatedKey`: một lần Query trả tối đa 1 MB; còn dữ liệu thì phải hỏi tiếp từ chỗ đó.

Apply `infra/asg` (23 tài nguyên, khoảng 2,5 phút) rồi `infra/web` (CloudFront, khoảng 4 phút), và thử:

```
$ curl -s https://todo.example.com/api/info
{"version": "v4", "host": "ip-10-0-10-241.ap-southeast-1.compute.internal", "attachments": false, "storage": "dynamodb"}
$ curl -s -X POST https://todo.example.com/api/todos -H 'Content-Type: application/json' -d '{"title":"Học DynamoDB","due":"2026-12-20"}'
{"id": "1797177473573-69f433", "title": "Học DynamoDB", "created_at": 1797177473, "due": "2026-12-20"}
$ curl -s https://todo.example.com/api/todos
[{"id": "1797177473573-69f433", "title": "Học DynamoDB", "created_at": 1797177473, "due": "2026-12-20"}]
```

`storage` giờ là `dynamodb`, và todo vừa tạo có `id` dạng chuỗi theo thời gian.

#### 4. Đọc ghi bằng CLI, đo capacity

Phần này dùng AWS CLI từ laptop để thấy từng lệnh và chi phí của nó. Tham số `--return-consumed-capacity` cho DynamoDB trả về số capacity unit mà lệnh đã tốn: `TOTAL` cho tổng, `INDEXES` cho từng phần (bảng, từng index).

##### 4.1. Xem bảng

```
$ aws dynamodb describe-table --table-name todos --query 'Table.{Status:TableStatus,Billing:BillingModeSummary.BillingMode,Keys:KeySchema,LSI:LocalSecondaryIndexes[].IndexName,GSI:GlobalSecondaryIndexes[].{Name:IndexName,Keys:KeySchema,Projection:Projection},Items:ItemCount,Class:TableClassSummary.TableClass}'
{
    "Status": "ACTIVE",
    "Billing": "PAY_PER_REQUEST",
    "Keys": [
        {
            "AttributeName": "owner",
            "KeyType": "HASH"
        },
        {
            "AttributeName": "todo_id",
            "KeyType": "RANGE"
        }
    ],
    "LSI": [
        "owner-due"
    ],
    "GSI": [
        {
            "Name": "due-owner",
            "Keys": [
                {
                    "AttributeName": "due",
                    "KeyType": "HASH"
                },
                {
                    "AttributeName": "owner",
                    "KeyType": "RANGE"
                }
            ],
            "Projection": {
                "ProjectionType": "INCLUDE",
                "NonKeyAttributes": [
                    "title"
                ]
            }
        }
    ],
    "Items": 0,
    "Class": null
}
```

`Class` là `null` nghĩa là table class mặc định (Standard). `ItemCount` được cập nhật khoảng sáu giờ một lần, nên đừng dùng nó để đếm.

##### 4.2. PutItem, GetItem, UpdateItem

CLI viết item theo dạng có kiểu: mỗi giá trị là một object `{"S": ...}` (string), `{"N": ...}` (number, luôn viết trong dấu nháy), `{"BOOL": ...}`.

```
$ aws dynamodb put-item --table-name todos --item '{"owner":{"S":"an"},"todo_id":{"S":"0001"},"title":{"S":"Mua sữa"},"created_at":{"N":"1797177600"},"due":{"S":"2026-12-15"}}' --return-consumed-capacity TOTAL
{
    "ConsumedCapacity": {
        "TableName": "todos",
        "CapacityUnits": 3.0
    }
}

$ aws dynamodb get-item --table-name todos --key '{"owner":{"S":"an"},"todo_id":{"S":"0001"}}' --return-consumed-capacity TOTAL
{
    "Item": {
        "due": {
            "S": "2026-12-15"
        },
        "owner": {
            "S": "an"
        },
        "created_at": {
            "N": "1797177600"
        },
        "title": {
            "S": "Mua sữa"
        },
        "todo_id": {
            "S": "0001"
        }
    },
    "ConsumedCapacity": {
        "TableName": "todos",
        "CapacityUnits": 0.5
    }
}

$ aws dynamodb get-item --table-name todos --key '{"owner":{"S":"an"},"todo_id":{"S":"0001"}}' --consistent-read --return-consumed-capacity TOTAL --query ConsumedCapacity
{
    "TableName": "todos",
    "CapacityUnits": 1.0
}

$ aws dynamodb put-item --table-name todos --item '{"owner":{"S":"an"},"todo_id":{"S":"0001"},"title":{"S":"Ghi đè?"},"created_at":{"N":"1797177601"}}' --condition-expression 'attribute_not_exists(todo_id)'

aws: [ERROR]: An error occurred (ConditionalCheckFailedException) when calling the PutItem operation: The conditional request failed

$ aws dynamodb update-item --table-name todos --key '{"owner":{"S":"an"},"todo_id":{"S":"0001"}}' --update-expression 'SET done = :t' --expression-attribute-values '{":t":{"BOOL":true}}' --return-values ALL_NEW --return-consumed-capacity TOTAL
{
    "Attributes": {
        "title": {
            "S": "Mua sữa"
        },
        "created_at": {
            "N": "1797177600"
        },
        "done": {
            "BOOL": true
        },
        "owner": {
            "S": "an"
        },
        "due": {
            "S": "2026-12-15"
        },
        "todo_id": {
            "S": "0001"
        }
    },
    "ConsumedCapacity": {
        "TableName": "todos",
        "CapacityUnits": 2.0
    }
}

$ aws dynamodb put-item --table-name todos --item '{"owner":{"S":"an"},"title":{"S":"Thiếu sort key"}}'

aws: [ERROR]: An error occurred (ValidationException) when calling the PutItem operation: One or more parameter values were invalid: Missing the key todo_id in the item
```

Đọc kết quả từng lệnh:

- **PutItem tốn 3 WCU**: item nhỏ hơn 1 KB, nhưng nó có `due`, nên được ghi vào bảng, vào LSI và vào GSI.
- **GetItem tốn 0,5 RCU** với đọc mặc định (eventually consistent), **1 RCU** khi thêm `--consistent-read`.
- PutItem có điều kiện `attribute_not_exists(todo_id)` trên một khoá đã tồn tại trả lỗi `ConditionalCheckFailedException`, và item cũ không bị ghi đè.
- **UpdateItem tốn 2 WCU**, không phải 3: lý do ở mục tiếp theo.
- Item thiếu sort key bị từ chối ngay: khoá chính là phần duy nhất của schema mà DynamoDB kiểm tra.

##### 4.3. Index tốn bao nhiêu khi ghi

Dùng `INDEXES` để xem từng phần. Tôi xoá rồi tạo lại item `0002`, sửa `done`, sửa `title`, rồi tạo item `0003` không có `due` và item `0004` có một ghi chú dài 3.500 ký tự:

```
$ aws dynamodb delete-item --table-name todos --key '{"owner":{"S":"an"},"todo_id":{"S":"0002"}}' --return-consumed-capacity INDEXES
{
    "ConsumedCapacity": {
        "TableName": "todos",
        "CapacityUnits": 3.0,
        "Table": {
            "CapacityUnits": 1.0
        },
        "LocalSecondaryIndexes": {
            "owner-due": {
                "CapacityUnits": 1.0
            }
        },
        "GlobalSecondaryIndexes": {
            "due-owner": {
                "CapacityUnits": 1.0
            }
        }
    }
}

$ aws dynamodb put-item --table-name todos --item '{"owner":{"S":"an"},"todo_id":{"S":"0002"},"title":{"S":"Đọc sách"},"created_at":{"N":"1797177700"},"due":{"S":"2026-12-16"}}' --return-consumed-capacity INDEXES
{
    "ConsumedCapacity": {
        "TableName": "todos",
        "CapacityUnits": 3.0,
        "Table": {
            "CapacityUnits": 1.0
        },
        "LocalSecondaryIndexes": {
            "owner-due": {
                "CapacityUnits": 1.0
            }
        },
        "GlobalSecondaryIndexes": {
            "due-owner": {
                "CapacityUnits": 1.0
            }
        }
    }
}

$ aws dynamodb update-item --table-name todos --key '{"owner":{"S":"an"},"todo_id":{"S":"0002"}}' --update-expression 'SET done = :t' --expression-attribute-values '{":t":{"BOOL":true}}' --return-consumed-capacity INDEXES
{
    "ConsumedCapacity": {
        "TableName": "todos",
        "CapacityUnits": 2.0,
        "Table": {
            "CapacityUnits": 1.0
        },
        "LocalSecondaryIndexes": {
            "owner-due": {
                "CapacityUnits": 1.0
            }
        }
    }
}

$ aws dynamodb update-item --table-name todos --key '{"owner":{"S":"an"},"todo_id":{"S":"0002"}}' --update-expression 'SET title = :t' --expression-attribute-values '{":t":{"S":"Đọc hết sách"}}' --return-consumed-capacity INDEXES
{
    "ConsumedCapacity": {
        "TableName": "todos",
        "CapacityUnits": 3.0,
        "Table": {
            "CapacityUnits": 1.0
        },
        "LocalSecondaryIndexes": {
            "owner-due": {
                "CapacityUnits": 1.0
            }
        },
        "GlobalSecondaryIndexes": {
            "due-owner": {
                "CapacityUnits": 1.0
            }
        }
    }
}

$ aws dynamodb put-item --table-name todos --item '{"owner":{"S":"an"},"todo_id":{"S":"0003"},"title":{"S":"Không có hạn"},"created_at":{"N":"1797177800"}}' --return-consumed-capacity INDEXES
{
    "ConsumedCapacity": {
        "TableName": "todos",
        "CapacityUnits": 1.0,
        "Table": {
            "CapacityUnits": 1.0
        }
    }
}

$ aws dynamodb put-item --table-name todos --item '{"owner":{"S":"an"},"todo_id":{"S":"0004"},"title":{"S":"Ghi chú dài"},"note":{"S":"xxxx... (3.500 ký tự)"}}' --return-consumed-capacity TOTAL
{
    "ConsumedCapacity": {
        "TableName": "todos",
        "CapacityUnits": 4.0
    }
}

$ aws dynamodb get-item --table-name todos --key '{"owner":{"S":"an"},"todo_id":{"S":"0004"}}' --return-consumed-capacity TOTAL --query ConsumedCapacity
{
    "TableName": "todos",
    "CapacityUnits": 0.5
}

$ aws dynamodb get-item --table-name todos --key '{"owner":{"S":"an"},"todo_id":{"S":"0004"}}' --projection-expression title --return-consumed-capacity TOTAL
{
    "Item": {
        "title": {
            "S": "Ghi chú dài"
        }
    },
    "ConsumedCapacity": {
        "TableName": "todos",
        "CapacityUnits": 0.5
    }
}
```

Bảng sau tóm lại:

| Lệnh | Bảng | LSI `owner-due` (projection ALL) | GSI `due-owner` (INCLUDE title) | Tổng |
|---|---|---|---|---|
| Xoá hoặc tạo item có `due` | 1 | 1 | 1 | 3 |
| Sửa `done` | 1 | 1 | 0 | 2 |
| Sửa `title` | 1 | 1 | 1 | 3 |
| Tạo item không có `due` | 1 | 0 | 0 | 1 |
| Tạo item 3,5 KB, không có `due` | 4 | 0 | 0 | 4 |

Ba điều rút ra:

- Mỗi index là một lần ghi nữa. Sửa `done` không chạm tới GSI vì GSI không chứa `done`; sửa `title` thì có, vì `title` được project sang GSI. Projection càng rộng, ghi càng tốn.
- Item không có attribute khoá của index (`due`) thì **không có mặt trong index**: index như vậy gọi là **sparse index**, và đó là một cách lọc rẻ, ví dụ index chỉ chứa những todo có hạn chót.
- GetItem item 3,5 KB vẫn tốn 0,5 RCU, kể cả khi chỉ lấy `title` bằng `--projection-expression`. Capacity tính trên cả item.

##### 4.4. Reserved word

DynamoDB có một danh sách hơn 500 từ dành riêng (`OWNER`, `NAME`, `STATUS`, `DATA`, `COUNT`...), không viết thẳng được trong expression:

```
$ aws dynamodb query --table-name todos --key-condition-expression 'owner = :o' --expression-attribute-values '{":o":{"S":"u07"}}' --select COUNT

aws: [ERROR]: An error occurred (ValidationException) when calling the Query operation: Invalid KeyConditionExpression: Attribute name is a reserved keyword; reserved keyword: owner
```

Cách xử lý là đặt tên thay thế bắt đầu bằng `#` trong `--expression-attribute-names`, như `#o` ở các lệnh trên và trong code của app.

#### 5. Query, Scan và index

Để thấy khác biệt giữa Query và Scan, bảng cần đủ dữ liệu. Script `seed.py` ghi 2.000 todo của 20 người (`u01` tới `u20`), mỗi người 100 todo, khoảng một nửa có hạn chót trong 30 ngày tới, khoảng 30% đã xong. Script dùng boto3 trên laptop (trong một virtualenv riêng cho lab):

```python
"""Nạp 2.000 todo mẫu: 20 người (u01..u20), mỗi người 100 todo.
Khoảng một nửa có hạn chót (due) trong 30 ngày tới, khoảng 30% đã xong.
Dùng: python seed.py   (cần boto3, profile và region qua biến môi trường)"""
import datetime
import random
import time

import boto3

random.seed(32)  # cố định để chạy lại ra cùng dữ liệu
table = boto3.resource("dynamodb").Table("todos")
start = datetime.date(2026, 12, 14)
t0 = time.time()
n = 0
# batch_writer gom item thành từng lô BatchWriteItem (25 item/lô) và tự gửi lại
# những item bị trả về trong UnprocessedItems.
with table.batch_writer() as batch:
    for u in range(1, 21):
        owner = f"u{u:02d}"
        for i in range(100):
            created = 1797000000 + u * 1000 + i
            item = {"owner": owner, "todo_id": f"{created * 1000:013d}-{i:06x}",
                    "title": f"Việc số {i} của {owner}", "created_at": created,
                    "done": random.random() < 0.3}
            if random.random() < 0.5:
                item["due"] = (start + datetime.timedelta(days=random.randrange(30))).isoformat()
            batch.put_item(Item=item)
            n += 1
print(f"đã ghi {n} item trong {time.time() - t0:.1f} giây")
```

```
$ python seed.py
đã ghi 2000 item trong 4.8 giây
```

`batch_writer` gom item thành từng lô 25 item, đúng giới hạn của `BatchWriteItem`, và tự gửi lại những item DynamoDB trả về trong `UnprocessedItems`.

##### 5.1. Query, Scan và FilterExpression

```
$ aws dynamodb query --table-name todos --key-condition-expression '#o = :o' --expression-attribute-names '{"#o":"owner"}' --expression-attribute-values '{":o":{"S":"u07"}}' --return-consumed-capacity TOTAL --query '{Count:Count,ScannedCount:ScannedCount,RCU:ConsumedCapacity.CapacityUnits}'
{
    "Count": 100,
    "ScannedCount": 100,
    "RCU": 1.5
}

$ aws dynamodb query --table-name todos --key-condition-expression '#o = :o' --filter-expression 'done = :f' --expression-attribute-names '{"#o":"owner"}' --expression-attribute-values '{":o":{"S":"u07"},":f":{"BOOL":false}}' --return-consumed-capacity TOTAL --query '{Count:Count,ScannedCount:ScannedCount,RCU:ConsumedCapacity.CapacityUnits}'
{
    "Count": 67,
    "ScannedCount": 100,
    "RCU": 1.5
}

$ aws dynamodb scan --table-name todos --return-consumed-capacity TOTAL --no-paginate --query '{Count:Count,ScannedCount:ScannedCount,RCU:ConsumedCapacity.CapacityUnits}'
{
    "Count": 2005,
    "ScannedCount": 2005,
    "RCU": 24.0
}

$ aws dynamodb scan --table-name todos --filter-expression '#o = :o' --expression-attribute-names '{"#o":"owner"}' --expression-attribute-values '{":o":{"S":"u07"}}' --return-consumed-capacity TOTAL --no-paginate --query '{Count:Count,ScannedCount:ScannedCount,RCU:ConsumedCapacity.CapacityUnits}'
{
    "Count": 100,
    "ScannedCount": 2005,
    "RCU": 24.0
}

$ aws dynamodb query --table-name todos --index-name owner-due --key-condition-expression '#o = :o AND due BETWEEN :a AND :b' --expression-attribute-names '{"#o":"owner"}' --expression-attribute-values '{":o":{"S":"u07"},":a":{"S":"2026-12-14"},":b":{"S":"2026-12-20"}}' --projection-expression 'due, title' --return-consumed-capacity TOTAL
{
    "Items": [
        {
            "due": {
                "S": "2026-12-14"
            },
            "title": {
                "S": "Việc số 79 của u07"
            }
        },
        {
            "due": {
                "S": "2026-12-14"
            },
            "title": {
                "S": "Việc số 6 của u07"
            }
        },
        {
            "due": {
                "S": "2026-12-14"
            },
            "title": {
                "S": "Việc số 25 của u07"
            }
        },
        {
            "due": {
                "S": "2026-12-16"
            },
            "title": {
                "S": "Việc số 68 của u07"
            }
        },
        {
            "due": {
                "S": "2026-12-16"
            },
            "title": {
                "S": "Việc số 17 của u07"
            }
        },
        {
            "due": {
                "S": "2026-12-17"
            },
            "title": {
                "S": "Việc số 14 của u07"
            }
        },
        {
            "due": {
                "S": "2026-12-17"
            },
            "title": {
                "S": "Việc số 41 của u07"
            }
        },
        {
            "due": {
                "S": "2026-12-18"
            },
            "title": {
                "S": "Việc số 87 của u07"
            }
        },
        {
            "due": {
                "S": "2026-12-18"
            },
            "title": {
                "S": "Việc số 36 của u07"
            }
        },
        {
            "due": {
                "S": "2026-12-20"
            },
            "title": {
                "S": "Việc số 90 của u07"
            }
        }
    ],
    "Count": 10,
    "ScannedCount": 10,
    "ConsumedCapacity": {
        "TableName": "todos",
        "CapacityUnits": 0.5
    }
}

$ aws dynamodb query --table-name todos --index-name due-owner --key-condition-expression 'due = :d' --expression-attribute-values '{":d":{"S":"2026-12-20"}}' --return-consumed-capacity TOTAL --query '{Count:Count,RCU:ConsumedCapacity.CapacityUnits,First3:Items[:3]}'
{
    "Count": 37,
    "RCU": 0.5,
    "First3": [
        {
            "due": {
                "S": "2026-12-20"
            },
            "title": {
                "S": "Học DynamoDB"
            },
            "owner": {
                "S": "public"
            },
            "todo_id": {
                "S": "1797177473573-69f433"
            }
        },
        {
            "title": {
                "S": "Việc số 92 của u01"
            },
            "owner": {
                "S": "u01"
            },
            "due": {
                "S": "2026-12-20"
            },
            "todo_id": {
                "S": "1797001092000-00005c"
            }
        },
        {
            "owner": {
                "S": "u02"
            },
            "due": {
                "S": "2026-12-20"
            },
            "title": {
                "S": "Việc số 71 của u02"
            },
            "todo_id": {
                "S": "1797002071000-000047"
            }
        }
    ]
}

$ aws dynamodb query --table-name todos --index-name due-owner --key-condition-expression 'due = :d' --expression-attribute-values '{":d":{"S":"2026-12-20"}}' --consistent-read

aws: [ERROR]: An error occurred (ValidationException) when calling the Query operation: Consistent reads are not supported on global secondary indexes

$ aws dynamodb query --table-name todos --index-name due-owner --key-condition-expression 'due = :d' --expression-attribute-values '{":d":{"S":"2026-12-20"}}' --projection-expression 'title, done'

aws: [ERROR]: An error occurred (ValidationException) when calling the Query operation: One or more parameter values were invalid: Global secondary index due-owner does not project [done]

$ aws dynamodb query --table-name todos --key-condition-expression '#o = :o' --expression-attribute-names '{"#o":"owner"}' --expression-attribute-values '{":o":{"S":"u07"}}' --limit 3 --no-paginate --query '{Count:Count,Ids:Items[].todo_id.S,LastEvaluatedKey:LastEvaluatedKey}'
{
    "Count": 3,
    "Ids": [
        "1797007000000-000000",
        "1797007001000-000001",
        "1797007002000-000002"
    ],
    "LastEvaluatedKey": {
        "todo_id": {
            "S": "1797007002000-000002"
        },
        "owner": {
            "S": "u07"
        }
    }
}
```

Bốn lệnh đầu cho thấy điều quan trọng nhất của DynamoDB:

| Lệnh | Item trả về | Item đã đọc | RCU |
|---|---|---|---|
| Query `owner = u07` | 100 | 100 | 1,5 |
| Query `owner = u07`, lọc `done = false` | 67 | 100 | 1,5 |
| Scan cả bảng | 2.005 | 2.005 | 24 |
| Scan, lọc `owner = u07` | 100 | 2.005 | 24 |

- Query đi thẳng tới partition của `u07` và chỉ đọc 100 item của người đó. Scan đọc **mọi** item trong bảng.
- `FilterExpression` chạy **sau khi** đọc: `ScannedCount` là số item đã đọc (và trả tiền), `Count` là số item còn lại sau khi lọc. Lọc không làm giảm RCU. Scan có filter để lấy đúng 100 item của `u07` tốn gấp 16 lần Query, và khoảng cách đó tăng theo cỡ bảng: với một triệu item, Scan đọc cả triệu.

Trong lab, Scan cả bảng 2.005 item chỉ tốn 24 RCU, tức vài phần triệu USD. Nhưng nếu một API gọi Scan mỗi request trên bảng hàng GB, hoá đơn và độ trễ tăng theo cỡ bảng. Scan hợp với việc chạy một lần (xuất dữ liệu, migration), không hợp với đường đi chính của app.

Console cho thấy cùng điều đó bằng con số **Efficiency**. Ở **Explore items**, Query `owner = u07` với filter `done = false`:

![Query có filter trên console: Efficiency 50%]({{ site.baseurl }}/assets/images/post_255/console-05-query-filter.jpg)

Efficiency là tỷ lệ giữa số item trả về và số item đã đọc. Console hiển thị 50 item mỗi trang, và để có trang đầu, nó đã đọc cả 100 item của `u07`, nên Efficiency là 50%.

##### 5.2. Query trên LSI và GSI

Hai lệnh tiếp theo trong log dùng index:

- Query LSI `owner-due` với `owner = u07` và `due BETWEEN 2026-12-14 AND 2026-12-20` trả về 10 todo xếp theo hạn chót, tốn 0,5 RCU. Điều kiện trên sort key (`BETWEEN`, `<`, `>`, `begins_with`) được tính trong khoá, không phải lọc sau.
- Query GSI `due-owner` với `due = 2026-12-20` trả về 37 todo của nhiều người khác nhau, kể cả todo `public` tạo qua API ở mục 3.4. Đây là câu hỏi bảng chính không trả lời được nếu không Scan.

Ba lệnh cuối cho thấy giới hạn của GSI và cách phân trang:

- GSI **không hỗ trợ strongly consistent read**: DynamoDB chép dữ liệu sang GSI bất đồng bộ, nên ngay sau một lần ghi, GSI có thể chưa thấy item mới. LSI thì có, vì nó nằm cùng partition với bảng.
- Hỏi GSI một attribute nó không project (`done`) thì bị từ chối. Với LSI, DynamoDB tự đọc thêm từ bảng (tốn thêm RCU); với GSI thì không thể.
- `--limit 3` trả 3 item kèm `LastEvaluatedKey`. Gửi lại giá trị đó trong `ExclusiveStartKey` để lấy trang tiếp theo; đây chính là vòng lặp trong `ddb_load()` của app.

| | LSI | GSI |
|---|---|---|
| Partition key | Giống bảng | Khác tuỳ ý |
| Tạo lúc nào | Chỉ khi tạo bảng | Lúc nào cũng được, xoá cũng được |
| Số lượng | Tối đa 5 mỗi bảng | Mặc định 20, xin tăng được |
| Strongly consistent read | Có | Không |
| Capacity | Dùng chung với bảng | Riêng (provisioned: đặt riêng RCU/WCU cho GSI) |
| Giới hạn | Mỗi giá trị partition key (cả bảng và LSI) tối đa 10 GB | Không có giới hạn đó |

Trong thực tế, GSI được dùng nhiều hơn hẳn vì linh hoạt. LSI hợp khi cần đọc strongly consistent theo một thứ tự khác trong cùng partition, và chấp nhận giới hạn 10 GB mỗi partition key. Với bảng provisioned, nếu GSI không đủ WCU thì **ghi vào bảng chính cũng bị throttle**, nên WCU của GSI nên đặt ít nhất bằng của bảng.

#### 6. Throttle: provisioned và on-demand

Câu hỏi cuối của bài: chuyện gì xảy ra khi app ghi nhanh hơn capacity cho phép? Tôi tạo một bảng phụ `todos-provisioned` ở chế độ provisioned với 1 RCU và 1 WCU, tức một lần ghi 1 KB mỗi giây:

```
$ aws dynamodb create-table --table-name todos-provisioned --attribute-definitions AttributeName=pk,AttributeType=S AttributeName=sk,AttributeType=S --key-schema AttributeName=pk,KeyType=HASH AttributeName=sk,KeyType=RANGE --billing-mode PROVISIONED --provisioned-throughput ReadCapacityUnits=1,WriteCapacityUnits=1 --tags Key=Project,Value=aws-lab --query 'TableDescription.{Status:TableStatus,Throughput:ProvisionedThroughput}'
{
    "Status": "CREATING",
    "Throughput": {
        "NumberOfDecreasesToday": 0,
        "ReadCapacityUnits": 1,
        "WriteCapacityUnits": 1
    }
}
```

Script `throttle.py` ghi liên tục bằng 4 thread trong 60 giây và tắt cơ chế tự thử lại của SDK (`max_attempts: 1`), để mỗi request bị từ chối hiện ra nguyên vẹn:

```python
"""Ghi liên tục vào bảng provisioned 1 WCU trong 60 giây, 4 thread, KHÔNG để SDK tự thử lại,
rồi in số lần ghi thành công và số lần bị throttle theo từng 10 giây."""
import collections
import threading
import time

import boto3
from botocore.config import Config
from botocore.exceptions import ClientError

ddb = boto3.client("dynamodb", config=Config(retries={"max_attempts": 1, "mode": "standard"}))
T0 = time.time()
stats = collections.defaultdict(collections.Counter)
lock = threading.Lock()


def worker(w):
    i = 0
    while time.time() - T0 < 60:
        i += 1
        try:
            ddb.put_item(TableName="todos-provisioned",
                         Item={"pk": {"S": f"w{w}"}, "sk": {"S": f"{i:06d}"}})
            kind = "ok"
        except ClientError as e:
            kind = e.response["Error"]["Code"]
        with lock:
            stats[int(time.time() - T0) // 10 * 10][kind] += 1


threads = [threading.Thread(target=worker, args=(w,)) for w in range(4)]
for t in threads:
    t.start()
for t in threads:
    t.join()
for sec in sorted(stats):
    print(f"giây {sec:2d}-{sec + 9:2d}: " + ", ".join(f"{k} {v}" for k, v in sorted(stats[sec].items())))
```

```
$ python throttle.py
giây  0- 9: ProvisionedThroughputExceededException 43, ok 187
giây 10-19: ProvisionedThroughputExceededException 44, ok 90
giây 20-29: ProvisionedThroughputExceededException 88, ok 57
giây 30-39: ProvisionedThroughputExceededException 716, ok 9
giây 40-49: ProvisionedThroughputExceededException 751, ok 9
giây 50-59: ProvisionedThroughputExceededException 742, ok 9
giây 60-69: ProvisionedThroughputExceededException 4
```

Trong khoảng 30 giây đầu, gần 340 lần ghi thành công, dù bảng chỉ có 1 WCU. Đó là **burst capacity**: DynamoDB giữ lại tới 300 giây capacity chưa dùng, và cho dùng nó khi có đợt tải bất ngờ. Khi phần dự trữ cạn, bảng chỉ nhận đúng khoảng một lần ghi mỗi giây (9 lần mỗi 10 giây), còn lại bị từ chối với `ProvisionedThroughputExceededException`. Tổng cộng 361 lần ghi thành công trong 60 giây, khớp với 300 giây dự trữ cộng 60 giây ở mức 1 WCU.

CloudWatch ghi nhận cùng câu chuyện qua hai metric của bảng:

```
$ aws cloudwatch get-metric-statistics --namespace AWS/DynamoDB --metric-name 'ConsumedWriteCapacityUnits \'
    --dimensions Name=TableName,Value=todos-provisioned --start-time ... --end-time ... --period 60 --statistics Sum
# (tương tự với --metric-name WriteThrottleEvents; chỉ giữ hai cột thời gian và tổng)
== ConsumedWriteCapacityUnits
2026-12-13T22:54:00+07:00	0.0
2026-12-13T22:55:00+07:00	0.0
2026-12-13T22:56:00+07:00	0.0
2026-12-13T22:57:00+07:00	0.0
2026-12-13T22:58:00+07:00	0.0
2026-12-13T22:59:00+07:00	130.0
2026-12-13T23:00:00+07:00	231.0
2026-12-13T23:01:00+07:00	0.0
2026-12-13T23:02:00+07:00	0.0
2026-12-13T23:03:00+07:00	2841.0
2026-12-13T23:04:00+07:00	1974.0
== WriteThrottleEvents
2026-12-13T22:59:00+07:00	56.0
2026-12-13T23:00:00+07:00	2508.0
```

`ConsumedWriteCapacityUnits` ở hai phút của lần thử đầu cộng lại là 361, đúng bằng số lần ghi thành công. `WriteThrottleEvents` cho thấy có throttle; con số không khớp hoàn toàn với số request bị từ chối mà script đếm được (2.388), nên tôi dùng metric này để biết có throttle và khi nào, không dùng để đếm chính xác. Một alarm trên `WriteThrottleEvents` và `ReadThrottleEvents` (Bài 47) là cách để biết bảng provisioned thiếu capacity.

Trong ứng dụng thật, SDK tự thử lại request bị throttle với thời gian chờ tăng dần (exponential backoff), nên người dùng thấy request chậm đi trước khi thấy lỗi. Tắt việc thử lại chỉ để lab nhìn rõ.

Giờ đổi bảng đó sang on-demand và chạy lại đúng script:

```
$ aws dynamodb update-table --table-name todos-provisioned --billing-mode PAY_PER_REQUEST --query "TableDescription.TableStatus"
"UPDATING"
# ACTIVE sau 142 giây
$ python throttle.py
giây  0- 9: ok 754
giây 10-19: ok 819
giây 20-29: ok 805
giây 30-39: ok 811
giây 40-49: ok 810
giây 50-59: ok 812
giây 60-69: ok 4
$ aws dynamodb update-table --table-name todos-provisioned --billing-mode PROVISIONED --provisioned-throughput ReadCapacityUnits=1,WriteCapacityUnits=1
"UPDATING"
```

Đổi mode mất 142 giây. Sau đó, cùng 4 thread ghi được khoảng 810 lần mỗi 10 giây, không có lần nào bị throttle. Lệnh cuối đổi ngược về provisioned, được chấp nhận ngay: từ on-demand về provisioned thì đổi lúc nào cũng được; chiều ngược lại tối đa bốn lần trong 24 giờ. Xong phần này, tôi xoá bảng `todos-provisioned`:

```
$ aws dynamodb delete-table --table-name todos-provisioned --query "TableDescription.TableStatus"
"DELETING"
```

#### 7. Kiểm tra

##### 7.1. Đọc lại cấu hình

| Thành phần | Cấu hình | Vì sao |
|---|---|---|
| Bảng `todos` | On-demand, partition key `owner`, sort key `todo_id` | Access pattern chính: todo của một người, theo thứ tự tạo |
| LSI `owner-due` | Sort key `due`, projection ALL | Todo của một người theo hạn chót, đọc strongly consistent được |
| GSI `due-owner` | Partition key `due`, sort key `owner`, INCLUDE `title` | Todo hết hạn trong ngày, của mọi người |
| Gateway endpoint | `todo-dynamodb-gateway` trên route table private | App trong subnet private gọi DynamoDB mà không cần NAT, miễn phí |
| Quyền của app | Query, GetItem, PutItem, UpdateItem, DeleteItem trên bảng và index | Không Scan, không quyền quản trị bảng |
| App | `DDB_TABLE=todos`, `owner = public`, `todo_id` theo thời gian | Bài 36 thay `public` bằng người dùng thật |

##### 7.2. Chạy script kiểm tra

```bash
#!/bin/bash
# Kiểm tra lab Bài 32. Dùng: DOMAIN=example.com bash check-32.sh
D=${DOMAIN:?đặt DOMAIN}; P=0; F=0
ok(){ echo "PASS  $1"; P=$((P+1)); }; no(){ echo "FAIL  $1"; F=$((F+1)); }

t=$(aws dynamodb describe-table --table-name todos --query "Table.[TableStatus,BillingModeSummary.BillingMode,KeySchema[0].AttributeName,KeySchema[1].AttributeName]" --output text)
[ "$t" = "ACTIVE	PAY_PER_REQUEST	owner	todo_id" ] && ok "1. bảng todos: on-demand, khoá owner + todo_id" || no "1. bảng todos: $t"

i=$(aws dynamodb describe-table --table-name todos --query "[Table.LocalSecondaryIndexes[0].IndexName, Table.GlobalSecondaryIndexes[0].IndexName, Table.GlobalSecondaryIndexes[0].IndexStatus]" --output text)
[ "$i" = "owner-due	due-owner	ACTIVE" ] && ok "2. có LSI owner-due và GSI due-owner" || no "2. index: $i"

e=$(aws ec2 describe-vpc-endpoints --filters Name=service-name,Values=com.amazonaws.${AWS_REGION:-ap-southeast-1}.dynamodb Name=tag:Name,Values=todo-dynamodb-gateway --query "VpcEndpoints[0].[VpcEndpointType,State]" --output text)
[ "$e" = "Gateway	available" ] && ok "3. gateway endpoint cho DynamoDB" || no "3. endpoint: $e"

s=$(curl -s https://todo.$D/api/info | python3 -c "import json,sys; print(json.load(sys.stdin)['storage'])")
[ "$s" = dynamodb ] && ok "4. API báo storage = dynamodb" || no "4. storage: $s"

id=$(curl -s -X POST https://todo.$D/api/todos -H "Content-Type: application/json" -d '{"title": "check-32", "due": "2026-12-31"}' | python3 -c "import json,sys; print(json.load(sys.stdin)['id'])")
g=$(aws dynamodb get-item --table-name todos --key "{\"owner\":{\"S\":\"public\"},\"todo_id\":{\"S\":\"$id\"}}" --query "Item.title.S" --output text)
[ "$g" = check-32 ] && ok "5. todo tạo qua API nằm trong bảng ($id)" || no "5. get-item: $g"

a=$(aws iam get-role-policy --role-name todo-asg-app-role --policy-name todo-dynamodb --query "PolicyDocument.Statement[0].Action" --output text)
case "$a" in *Scan*|*"dynamodb:*"*) no "6. quyền của app quá rộng: $a";; *Query*) ok "6. app chỉ có Query/GetItem/PutItem/UpdateItem/DeleteItem";; *) no "6. policy: $a";; esac

echo "Kết quả: $P PASS, $F FAIL"
```

```
PASS  1. bảng todos: on-demand, khoá owner + todo_id
PASS  2. có LSI owner-due và GSI due-owner
PASS  3. gateway endpoint cho DynamoDB
PASS  4. API báo storage = dynamodb
PASS  5. todo tạo qua API nằm trong bảng (1797178047621-d3f46d)
PASS  6. app chỉ có Query/GetItem/PutItem/UpdateItem/DeleteItem
Kết quả: 6 PASS, 0 FAIL
```

#### Dọn tài nguyên

Bảng phụ `todos-provisioned` đã xoá ở mục 6. Bảng `todos`, ALB, máy app và CloudFront được giữ lại cho Bài 33, nơi ta bật Streams, TTL, DAX, Global Tables và backup trên chính bảng này. Dữ liệu mẫu cũng giữ lại.

Nếu bạn dừng ở đây và không làm tiếp Bài 33, xoá theo thứ tự:

```bash
terraform -chdir=infra/web destroy
terraform -chdir=infra/asg destroy
terraform -chdir=infra/dynamodb destroy
```

Gateway endpoint của DynamoDB trong `infra/network` miễn phí, có thể giữ.

#### Tóm tắt

- **DynamoDB** là database key-value và document, không có server, gọi qua HTTPS bằng IAM, luôn chép trên ba AZ. Hợp khi access pattern rõ; không hợp với truy vấn tuỳ ý và JOIN.
- Khoá chính là **partition key** (bắt buộc) hoặc **partition key + sort key**. Partition key quyết định partition; nên có nhiều giá trị và được dùng đều để tránh **hot partition** (mỗi partition tối đa 3.000 RCU và 1.000 WCU mỗi giây).
- Thiết kế bảng bắt đầu từ **access pattern**, không phải từ dữ liệu.
- **RCU**: 4 KB một lần đọc strongly consistent; eventually consistent tốn một nửa. **WCU**: 1 KB một lần ghi. Cỡ item luôn làm tròn lên. Projection và filter không giảm capacity.
- Mỗi index là thêm một lần ghi; item không có khoá của index thì không vào index (**sparse index**).
- **On-demand**: trả theo request, không throttle trong giới hạn rộng, hợp với tải khó đoán. **Provisioned**: đặt trước, rẻ hơn khi tải đều, có auto scaling và **burst capacity** (tới 300 giây chưa dùng); vượt quá thì throttle.
- **Query** đọc một partition; **Scan** đọc cả bảng. **FilterExpression** lọc sau khi đọc, vẫn trả tiền cho mọi item đã đọc.
- **LSI**: cùng partition key, tạo lúc tạo bảng, tối đa 5, đọc strongly consistent được, giới hạn 10 GB mỗi partition key. **GSI**: partition key tuỳ ý, thêm xoá lúc nào cũng được, chỉ eventually consistent.
- App trong subnet private gọi DynamoDB qua **gateway endpoint** miễn phí, giống S3.
- Một số tên attribute (như `owner`) là **reserved word**; dùng `#tên` trong expression.

#### Góc ôn thi SAA

| Đề nói | Nghĩ ngay tới |
|---|---|
| "Key-value, độ trễ mili giây ổn định ở mọi quy mô, không quản lý server" | **DynamoDB** |
| "Cần JOIN, truy vấn tuỳ ý, transaction phức tạp nhiều bảng" | **RDS / Aurora**, không phải DynamoDB |
| "Tải không đoán trước được, bảng mới, tải lên xuống mạnh" | **On-demand** capacity |
| "Tải đều, đoán trước được, muốn tối ưu chi phí" | **Provisioned** + auto scaling (thêm reserved capacity) |
| "ProvisionedThroughputExceededException" | Thiếu capacity hoặc **hot partition**: tăng capacity, on-demand, đổi partition key, retry với backoff |
| "Một partition key bị đọc ghi quá nhiều" | Chọn partition key có nhiều giá trị hơn, thêm hậu tố (write sharding), hoặc cache (DAX, Bài 33) |
| "Tìm theo một attribute không phải khoá chính" | **GSI** |
| "Cùng partition key, xếp theo thứ tự khác, cần strongly consistent" | **LSI** (phải tạo cùng bảng) |
| "Scan chậm và tốn" | Đổi sang **Query** với khoá phù hợp hoặc thêm GSI |
| "EC2 trong subnet private gọi DynamoDB không qua Internet" | **Gateway VPC endpoint** cho DynamoDB |
| "Bảng lớn, dữ liệu ít truy cập, tiền lưu trữ là chính" | Table class **Standard-IA** |
| "Item lớn hơn 400 KB" | Lưu nội dung trong **S3**, DynamoDB chỉ giữ khoá và metadata |

#### Câu hỏi ôn tập

**Câu 1.** Một bảng DynamoDB lưu đơn hàng, partition key là `order_date` (dạng `2026-12-13`). Hệ thống ghi khoảng 3.000 đơn mỗi giây và thường xuyên gặp `ProvisionedThroughputExceededException`, dù tổng WCU đặt trước dư nhiều. Nguyên nhân có khả năng nhất?

- A. Bảng thiếu GSI.
- B. Mọi đơn trong ngày dồn vào một giá trị partition key, tạo hot partition.
- C. Bảng nên dùng table class Standard-IA.
- D. Item quá 400 KB.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Mọi lần ghi trong ngày có cùng partition key nên dồn vào một partition, mà mỗi partition chỉ nhận tối đa 1.000 WCU mỗi giây, bất kể tổng capacity của bảng (mục 1.1). Cách sửa: partition key có nhiều giá trị hơn (ví dụ `order_id`), hoặc thêm hậu tố ngẫu nhiên vào khoá (write sharding). A, C và D không gây throttle kiểu này.
</details>

**Câu 2.** Một app cần đọc dữ liệu theo một attribute không thuộc khoá chính của bảng DynamoDB đang chạy production. Bảng đã có dữ liệu. Cách nào phù hợp?

- A. Tạo LSI trên attribute đó.
- B. Tạo GSI trên attribute đó.
- C. Dùng Scan với FilterExpression.
- D. Tạo bảng mới và chép dữ liệu bằng tay.

<details markdown="1">
<summary>Đáp án</summary>

**B.** GSI thêm được vào bảng đang có dữ liệu, và DynamoDB tự chép dữ liệu cũ sang (mục 5.2). A không được: LSI chỉ tạo được lúc tạo bảng. C chạy được nhưng đọc cả bảng mỗi lần, tốn và chậm dần. D không cần thiết.
</details>

**Câu 3.** Một API đọc item ngay sau khi ghi và phải luôn thấy giá trị mới nhất. Cách đọc nào đúng?

- A. Query trên GSI với `ConsistentRead=true`.
- B. GetItem trên bảng với `ConsistentRead=true`.
- C. GetItem mặc định.
- D. Scan với FilterExpression.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Strongly consistent read trên bảng (hoặc LSI) luôn thấy lần ghi mới nhất, tốn gấp đôi RCU (mục 4.2). A bị từ chối: GSI không hỗ trợ strongly consistent read (mục 5.2). C là eventually consistent. D cũng eventually consistent mặc định, và đọc cả bảng.
</details>

**Câu 4.** Một startup ra mắt app mới, chưa biết lượng người dùng, tải có thể tăng gấp mười trong vài giờ khi có bài báo nói về app. Họ muốn không phải theo dõi capacity. Capacity mode nào?

- A. Provisioned, đặt RCU/WCU thấp.
- B. Provisioned với auto scaling.
- C. On-demand.
- D. Provisioned với reserved capacity.

<details markdown="1">
<summary>Đáp án</summary>

**C.** On-demand tự đáp ứng tải tăng đột ngột (ngay lập tức tới gấp đôi mức cao nhất trước đó), không cần đoán trước (mục 1.3). A sẽ throttle. B phản ứng sau vài phút nên vẫn có thể throttle khi tải tăng vọt. D cam kết trả trước cho mức tải chưa biết.
</details>

**Câu 5.** Một developer chạy Query trên partition key với FilterExpression `status = "open"`. Kết quả có `Count: 20`, `ScannedCount: 1000`. Nhận định nào đúng?

- A. Chỉ trả tiền cho 20 item.
- B. Trả tiền theo 1.000 item đã đọc; nên đưa `status` vào khoá (ví dụ sort key hoặc GSI) để Query chỉ đọc item cần.
- C. FilterExpression chạy trước khi đọc nên không tốn gì.
- D. Nên đổi sang Scan để rẻ hơn.

<details markdown="1">
<summary>Đáp án</summary>

**B.** FilterExpression chạy sau khi đọc; capacity tính theo item đã đọc (`ScannedCount`), không theo item trả về (mục 5.1). Đưa `status` vào khoá của một index (hoặc tạo sparse index chỉ chứa item `open`) để Query chỉ đọc đúng phần cần. A và C sai vì lý do trên. D đọc cả bảng, còn tốn hơn.
</details>

Bài 33 dùng tiếp bảng `todos`: bật **Streams** để thấy từng thay đổi, **TTL** để item tự hết hạn, đặt **DAX** phía trước để đọc với độ trễ micro giây, chép bảng sang Tokyo bằng **Global Tables**, ghi nhiều item cùng lúc bằng **transaction**, và sao lưu, khôi phục theo thời điểm.
