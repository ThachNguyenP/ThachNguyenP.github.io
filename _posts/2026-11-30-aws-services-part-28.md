---
layout: post
title:  "251. AWS cho backend developer (Bài 28: RDS phần 1: tạo PostgreSQL, giải thích mọi tham số, nối API vào database)."
date:   2026-11-30 12:30:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, RDS, PostgreSQL, Secrets Manager, Terraform]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 28
---
Từ Bài 18, todo API chạy trên hai máy EC2 sau ALB, nhưng mỗi máy vẫn ghi danh sách todo vào một file JSON trên đĩa của chính nó. Bài 27 đã thấy hậu quả: thêm một todo, request tiếp theo rơi vào máy kia và danh sách không có todo vừa thêm. Khi Auto Scaling Group thay một máy, dữ liệu trên máy đó mất theo. Với một API chạy trên nhiều máy, dữ liệu phải nằm ở một nơi chung, tách khỏi các máy app.

Nơi chung đó là một database. Bài này tạo **PostgreSQL trên Amazon RDS**, dịch vụ chạy database có quản lý của AWS, rồi chuyển API sang dùng nó. Phần lớn bài dành cho form tạo database trên console, vì form này dài, có nhiều giá trị mặc định đắt tiền hoặc không hợp với lab, và mỗi lựa chọn đều có hệ quả về chi phí, bảo mật hay khả năng khôi phục. Sau đó ta kết nối vào database từ laptop, đưa mọi thứ vào Terraform, và cho app đọc mật khẩu database từ Secrets Manager thay vì ghi mật khẩu vào cấu hình.

> **Trong bài này**
> - **Bạn sẽ làm được:** tạo DB subnet group và một database PostgreSQL trên console, hiểu từng tham số và chọn đúng cho lab; để RDS tự quản lý mật khẩu trong Secrets Manager; kết nối từ laptop vào database trong subnet private qua EC2 Instance Connect Endpoint; tạo parameter group riêng và phân biệt tham số static với dynamic; viết stack Terraform cho database; cho app trên Auto Scaling Group đọc secret bằng IAM role và ghi dữ liệu vào RDS; kiểm tra app chịu được việc đổi mật khẩu và database restart.
> - **Thời gian:** khoảng 90 phút, trong đó khoảng 20 phút là chờ database được tạo (mỗi lần khoảng 9 phút).
> - **Chi phí:** database `db.t4g.micro` 0,025 USD mỗi giờ, ổ 20 GiB khoảng 0,1 USD mỗi ngày, interface endpoint cho Secrets Manager 0,026 USD mỗi giờ (hai AZ), secret 0,40 USD mỗi tháng. Cộng ALB và hai máy app, cả lab tốn khoảng 0,1 USD mỗi giờ. Nếu tài khoản còn trong free tier, một phần chi phí database được miễn; xem mục **Free Tier** trong Billing để biết chính xác.
> - **Cần có:** stack `infra/network`, `infra/asg` và `infra/web` từ các bài trước (API sau ALB, phục vụ qua CloudFront).
> - **Đề thi SAA-C03:** thuộc D2 (khả năng phục hồi) và D3 (hiệu năng). Đề hay hỏi: RDS khác gì database tự chạy trên EC2, database đặt ở subnet private với SG tham chiếu SG, mã hoá (chỉ bật được lúc tạo), storage autoscaling, parameter group, mật khẩu trong Secrets Manager, IAM database authentication.

> **Thuật ngữ trong bài**
> - **DB instance**: một database chạy trên RDS, gồm một máy (instance class), một ổ (storage) và một engine (ở đây là PostgreSQL).
> - **Engine**: phần mềm database: PostgreSQL, MySQL, MariaDB, Oracle, SQL Server, Db2, hoặc Aurora.
> - **DB subnet group**: danh sách subnet mà RDS được phép đặt database vào.
> - **Endpoint**: tên DNS mà app dùng để kết nối, ví dụ `todo-db-tf.cx5xaf1mibdu.ap-southeast-1.rds.amazonaws.com`.
> - **Master user**: tài khoản quản trị tạo cùng database. Trên RDS, nó có nhiều quyền nhưng **không** phải superuser thật của PostgreSQL.
> - **Parameter group**: bộ tham số cấu hình engine, thay cho file `postgresql.conf`.
> - **Maintenance window**: khung giờ hằng tuần RDS được phép áp bản vá.
> - **Backup window**: khung giờ hằng ngày RDS chụp bản sao lưu tự động.
> - **Secret rotation**: Secrets Manager tự đổi mật khẩu theo lịch và cập nhật cả database lẫn secret.

#### 1. RDS là gì, và AWS lo những gì cho bạn

Trên VPS, chạy PostgreSQL nghĩa là tự cài gói, tự sửa `postgresql.conf` và `pg_hba.conf`, tự viết cron để `pg_dump` mỗi đêm, tự chép bản dump đi nơi khác, tự cập nhật bản vá, và khi ổ đầy lúc 2 giờ sáng thì chính bạn là người dậy xử lý. Chạy PostgreSQL trên một máy EC2 cũng y như vậy, chỉ khác là máy nằm trên AWS.

**Amazon RDS** (Relational Database Service) là dịch vụ chạy sẵn database quan hệ cho bạn. Bạn chọn engine, phiên bản, cỡ máy và dung lượng ổ; RDS dựng máy, cài engine, cấu hình sao lưu tự động, áp bản vá trong khung giờ bạn chọn, theo dõi tình trạng máy và có thể tự chuyển sang máy dự phòng khi máy chính hỏng (Bài 29). Đổi lại, bạn **không** có quyền SSH vào máy, không có tài khoản superuser thật sự, và chỉ chỉnh được những tham số mà RDS cho phép qua **parameter group**.

| Việc | PostgreSQL trên VPS hay EC2 | RDS |
|---|---|---|
| Cài đặt, nâng phiên bản | Bạn tự làm | Chọn trên console; nâng phiên bản bằng một lệnh |
| Sao lưu | Tự viết cron `pg_dump`, tự chép đi nơi khác | Tự động mỗi ngày, giữ 1 tới 35 ngày, khôi phục tới **từng giây** (Bài 29) |
| Bản vá hệ điều hành và engine | Tự làm | RDS áp trong **maintenance window** bạn chọn |
| Máy dự phòng | Tự dựng replication, tự viết script chuyển đổi | Bật **Multi-AZ** là xong (Bài 29) |
| Ổ đầy | Bạn phát hiện khi app lỗi | **Storage autoscaling** tự tăng dung lượng |
| Quyền truy cập máy | SSH, root | Không có; chỉ kết nối qua cổng database |
| Tham số engine | Sửa file cấu hình | Sửa qua **parameter group** |

RDS hỗ trợ sáu engine: PostgreSQL, MySQL, MariaDB, Oracle, SQL Server và Db2, cùng **Aurora** (bản MySQL và PostgreSQL do AWS viết lại phần lưu trữ, Bài 30). Series dùng PostgreSQL vì đây là lựa chọn phổ biến của backend hiện nay và là engine mà các ví dụ của Aurora dùng tiếp.

##### 1.1. Các mảnh của một RDS instance

Một database trên RDS được gọi là **DB instance**. Khi tạo nó, bạn sẽ gặp các khái niệm sau, nên làm quen trước một lượt:

- **DB instance class**: cỡ máy chạy database, ví dụ `db.t4g.micro` (2 vCPU, 1 GiB RAM, dòng burstable dùng chip Graviton). Tên có tiền tố `db.` nhưng cách đọc giống instance type của EC2 ở Bài 12.
- **Storage**: ổ EBS gắn vào instance. Loại `gp3` cho 3.000 IOPS ngay từ đầu; `io1`/`io2` khi cần IOPS cao và ổn định.
- **DB subnet group**: danh sách subnet (ít nhất hai AZ) mà RDS được đặt instance vào. Database nên nằm trong subnet **private**.
- **Security Group**: như với EC2, quyết định ai được kết nối tới cổng 5432.
- **Endpoint**: tên DNS để app kết nối, dạng `todo-db.xxxx.ap-southeast-1.rds.amazonaws.com`. App **luôn** dùng tên này, không dùng IP, vì khi failover tên vẫn giữ nhưng IP đổi.
- **Parameter group**: các tham số của engine (ví dụ `max_connections`, `log_min_duration_statement`). Bộ mặc định không sửa được; muốn sửa phải tạo bộ riêng.
- **Master user**: tài khoản quản trị tạo cùng instance. Mật khẩu của nó có thể để **Secrets Manager quản lý**: RDS tạo một secret, tự xoay mật khẩu, và bạn không bao giờ phải chép mật khẩu vào đâu.

##### 1.2. Kiến trúc của bài

App chạy trên các máy EC2 của Auto Scaling Group (Bài 18), trong subnet private. RDS cũng nằm trong subnet private, và Security Group của RDS chỉ nhận kết nối cổng 5432 từ **Security Group của máy app**, giống cách máy app chỉ nhận cổng 8000 từ SG của ALB. Không có đường nào từ Internet tới database.

Máy app cần hai thứ để kết nối: tên endpoint và mật khẩu. Tên endpoint không bí mật, nên đặt trong biến môi trường. Mật khẩu nằm trong secret do RDS tạo; máy app đọc secret bằng **IAM role** của nó (Bài 13), nên không có mật khẩu nào nằm trong user data, Terraform state hay code. Bài 34 sẽ nói kỹ về Secrets Manager; ở bài này ta chỉ dùng đúng một lệnh đọc secret.

Còn một chi tiết về mạng. Stack `infra/network` không tạo NAT Gateway để tiết kiệm (Bài 15), nên máy app không gọi được `secretsmanager.ap-southeast-1.amazonaws.com` qua Internet. Ta thêm một **interface endpoint** cho Secrets Manager: một card mạng trong mỗi subnet private, nhận request tới Secrets Manager ngay trong VPC. Người quản trị đi vào bằng EC2 Instance Connect Endpoint (mục 2.3). Toàn bộ kiến trúc khi xong bài:

![Kiến trúc Bài 28: trình duyệt gọi CloudFront, /api/* tới ALB trong subnet public, rồi tới hai máy app v3 trong Auto Scaling Group ở hai AZ. Máy app đọc secret qua interface endpoint của Secrets Manager và kết nối cổng 5432 có TLS tới RDS PostgreSQL 18 trong subnet private. Laptop đi qua EC2 Instance Connect Endpoint bằng SSH cổng 22 tới một máy app để chuyển cổng tới database]({{ site.baseurl }}/assets/images/post_251/architecture.svg)

#### 2. Chuẩn bị mạng

Database sẽ nằm trong subnet private, không có IP public. Vì vậy trước khi tạo nó, cần trả lời hai câu hỏi: ai được kết nối tới cổng 5432 của database, và người quản trị (tức là tôi, ngồi ở laptop) vào database bằng đường nào để chạy `psql`.

##### 2.1. Các stack của bài trước

Bài này dùng tiếp ba stack Terraform: `infra/network` (VPC hai AZ, subnet public và private, không có NAT Gateway, có S3 gateway endpoint), `infra/asg` (ALB, hai máy app, HTTPS) và `infra/web` (CloudFront của Bài 26 và 27). Nếu đã xoá, tạo lại bằng `terraform apply` theo thứ tự network, asg, web. Kiểm tra nhanh API vẫn chạy và vẫn đang ghi file trên đĩa của từng máy:

```bash
curl -s https://todo.example.com/api/info
```

```
{"version": "v2", "host": "ip-10-0-10-120.ap-southeast-1.compute.internal", "attachments": false}
```

##### 2.2. Security Group cho database

Tôi tạo Security Group `todo-db-sg` bằng CLI để dùng cho database tạo trên console. Nó chỉ nhận cổng 5432 từ **Security Group của máy app**, không nhận từ dải IP nào:

```bash
VPC=$(aws ec2 describe-vpcs --filters Name=tag:Name,Values=todo-vpc --query "Vpcs[0].VpcId" --output text)
APP_SG=$(aws ec2 describe-security-groups --filters Name=group-name,Values=todo-asg-app-sg --query "SecurityGroups[0].GroupId" --output text)
DB_SG=$(aws ec2 create-security-group --group-name todo-db-sg --description "PostgreSQL for todo" \
  --vpc-id $VPC --query GroupId --output text)
aws ec2 authorize-security-group-ingress --group-id $DB_SG --protocol tcp --port 5432 --source-group $APP_SG
```

Rule tham chiếu SG thay vì IP vì lý do đã gặp ở Bài 16: máy app được Auto Scaling Group thay liên tục và IP đổi theo, nhưng SG của chúng thì không đổi. Máy nào mang SG `todo-asg-app-sg` thì nối được, máy nào không mang thì không, kể cả khi nằm cùng subnet.

##### 2.3. Đường quản trị: EC2 Instance Connect Endpoint

Laptop không nối thẳng tới database được, vì database không có IP public. Có ba cách quen thuộc để đi vào một mạng private:

| Cách | Cần gì | Chi phí | Ghi chú |
|---|---|---|---|
| Máy **bastion** trong subnet public | Một máy EC2 có IP public, mở cổng 22 | Tiền máy, cộng công vá và giữ khoá SSH | Cách cũ; thêm một máy phải bảo vệ |
| **SSM Session Manager** port forwarding | SSM Agent trên máy, máy gọi được SSM (NAT hoặc 3 interface endpoint) | 3 endpoint khoảng 0,08 USD mỗi giờ | Không mở cổng nào; Bài 13 đã giới thiệu |
| **EC2 Instance Connect Endpoint** (EICE) | Một endpoint trong subnet private | Miễn phí | Mở SSH tới máy private bằng quyền IAM |

VPC của ta không có NAT và chưa có endpoint cho SSM, nên tôi chọn EICE, đã gặp ở Bài 13. EICE là một "cửa" do AWS quản lý, nằm trong subnet private; lệnh `aws ec2-instance-connect` trên laptop đi qua nó bằng HTTPS, được kiểm tra quyền IAM, rồi nối tới **cổng 22** của một máy trong VPC. Từ máy đó, SSH chuyển tiếp tiếp tới database (mục 5).

Endpoint cần một Security Group riêng. Tôi xoá rule outbound mặc định (cho đi mọi nơi) và chỉ cho nó đi tới cổng 22 của máy app; phía máy app cũng mở cổng 22, nhưng chỉ cho SG của endpoint:

```bash
EICE_SG=$(aws ec2 create-security-group --group-name todo-eice-sg --description "EC2 Instance Connect Endpoint" \
  --vpc-id $VPC --query GroupId --output text)
aws ec2 revoke-security-group-egress --group-id $EICE_SG --protocol all --cidr 0.0.0.0/0
aws ec2 authorize-security-group-egress --group-id $EICE_SG --protocol tcp --port 22 --source-group $APP_SG
aws ec2 authorize-security-group-ingress --group-id $APP_SG --protocol tcp --port 22 --source-group $EICE_SG

SUBNET=$(aws ec2 describe-subnets --filters Name=tag:Name,Values=todo-private-a --query "Subnets[0].SubnetId" --output text)
aws ec2 create-instance-connect-endpoint --subnet-id $SUBNET --security-group-ids $EICE_SG \
  --no-preserve-client-ip --tag-specifications "ResourceType=instance-connect-endpoint,Tags=[{Key=Project,Value=aws-lab}]" \
  --query "InstanceConnectEndpoint.[InstanceConnectEndpointId,State]" --output text
```

```
eice-0cc0cdc6b3bd86486	create-in-progress
```

`--no-preserve-client-ip` nghĩa là gói tin tới máy app mang IP của endpoint chứ không phải IP của laptop, nhờ vậy rule "từ SG của endpoint" khớp. Mỗi VPC có tối đa một EICE. Endpoint cần vài phút để chuyển sang `create-complete`; trong lúc đó ta tạo database.

Rule cổng 22 trên SG của máy app được thêm bằng CLI, ngoài Terraform. Vì stack `infra/asg` khai báo rule bằng các resource `aws_vpc_security_group_ingress_rule` riêng lẻ, Terraform không quản lý và cũng không xoá rule lạ này; nó chỉ cần được dọn ở cuối series (phần Dọn tài nguyên nói thứ tự).
#### 3. Tạo database trên console

Như mọi bài, tôi tạo bản đầu tiên trên console để thấy hết các tùy chọn, rồi mới làm bằng Terraform. Form tạo database của RDS dài và có nhiều giá trị mặc định **không** hợp với một lab nhỏ; phần này đi qua từng nhóm và nói rõ chỗ nào phải đổi.

##### 3.1. DB subnet group

Trước khi tạo database, cần một **DB subnet group**: danh sách subnet mà RDS được phép đặt database vào. Vào **Aurora and RDS**, mục **Subnet groups**, bấm **Create DB subnet group**. Đặt tên `todo-db-private`, chọn VPC `todo-vpc`, bỏ AZ `ap-southeast-1c` (VPC của ta chỉ có hai AZ), và chọn đúng hai subnet **private**:

![Create DB subnet group: AZ ap-southeast-1a và 1b, hai subnet todo-private-a và todo-private-b; thông báo Multi-AZ DB cluster cần 3 subnet ở 3 AZ]({{ site.baseurl }}/assets/images/post_251/console-01-subnet-group.jpg)

Có hai điều cần để ý. Thứ nhất, nếu để console tự tạo subnet group trong lúc tạo database, nó lấy **mọi** subnet của VPC, kể cả subnet public; database khi đó có thể nằm ở subnet public, dù không có IP public. Tự tạo subnet group trước giúp kiểm soát chuyện này. Thứ hai, dòng thông báo nhắc rằng kiểu **Multi-AZ DB cluster** cần ba subnet ở ba AZ; Bài 29 sẽ nói về kiểu này.

##### 3.2. Engine, cách tạo và template

Vào **Databases**, bấm **Create database**. Mục đầu tiên là engine; console chọn sẵn Aurora (PostgreSQL Compatible), ta đổi sang **PostgreSQL**:

![Engine options: Aurora (MySQL Compatible), Aurora (PostgreSQL Compatible), MySQL, PostgreSQL (đang chọn), MariaDB, Oracle, Microsoft SQL Server, IBM Db2]({{ site.baseurl }}/assets/images/post_251/console-02-engine.jpg)

Tiếp theo là cách tạo và template:

![Choose a database creation method: Full configuration (đang chọn), Easy create; Templates: Production, Dev/Test (đang chọn), Free tier]({{ site.baseurl }}/assets/images/post_251/console-03-method-template.jpg)

**Easy create** dùng các giá trị khuyến nghị và giấu phần lớn tùy chọn; ta chọn **Full configuration** để thấy hết. **Template** chỉ là bộ giá trị mặc định cho các mục bên dưới: Production chọn sẵn Multi-AZ, máy lớn, bật deletion protection; Free tier khoá vào các tùy chọn nằm trong free tier. Tôi chọn **Dev/Test**, rồi vẫn sửa từng mục bên dưới, vì như ta sẽ thấy, ngay cả Dev/Test cũng chọn sẵn những thứ khá đắt.

##### 3.3. Availability and durability

![Deployment options: Multi-AZ DB cluster deployment (3 instances) đang được chọn sẵn, Multi-AZ DB instance deployment (2 instances), Single-AZ DB instance deployment (1 instance)]({{ site.baseurl }}/assets/images/post_251/console-04-deployment-options.jpg)

Console chọn sẵn **Multi-AZ DB cluster** với ba instance, nghĩa là trả tiền cho ba máy. Ba lựa chọn này là chủ đề chính của Bài 29; ở bài này tôi chọn **Single-AZ DB instance** (một máy), đủ cho lab và rẻ nhất.

##### 3.4. Settings: phiên bản, tên, tài khoản quản trị

![Engine version PostgreSQL 18.3-R2; Enable RDS Extended Support chưa tích]({{ site.baseurl }}/assets/images/post_251/console-05-engine-version.jpg)

![DB instance identifier todo-db-console; Master username todo_admin; Credentials management: Managed in AWS Secrets Manager]({{ site.baseurl }}/assets/images/post_251/console-06-identifier-credentials.jpg)

![Select the encryption key aws/secretsmanager (default); Database authentication options: Password authentication (đang chọn), Password and IAM database authentication, Password and Kerberos authentication]({{ site.baseurl }}/assets/images/post_251/console-07-secret-auth.jpg)

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| Engine version | Phiên bản PostgreSQL. Hậu tố `-R2` là bản phát hành thứ hai của RDS cho phiên bản đó | 18.3-R2 (mặc định, mới nhất) | Chọn đúng phiên bản app đã kiểm thử; khi chuyển từ máy chủ cũ, chọn cùng phiên bản chính (major) |
| Enable RDS Extended Support | Trả thêm tiền để tiếp tục chạy một phiên bản chính đã hết hạn hỗ trợ chuẩn | Không tích | Chỉ khi chưa kịp nâng phiên bản. Nếu tích, khi phiên bản hết hạn, hoá đơn tăng đáng kể |
| DB instance identifier | Tên của database trong tài khoản, xuất hiện trong endpoint | `todo-db-console` | Đặt theo quy ước của nhóm; đổi được sau, nhưng endpoint đổi theo |
| Master username | Tài khoản quản trị tạo cùng database | `todo_admin` | Tránh `postgres` hay `admin` để khó đoán hơn |
| Credentials management | Ai giữ mật khẩu của master user | **Managed in AWS Secrets Manager** | Self managed khi công cụ của bạn chưa đọc được Secrets Manager, hoặc khi cần **read replica** cho PostgreSQL: RDS không cho tạo read replica khi bật lựa chọn này (Bài 29) |
| Encryption key (của secret) | Khoá KMS mã hoá secret | `aws/secretsmanager` | Khoá của riêng bạn (Bài 35) khi cần kiểm soát ai được giải mã |
| Database authentication | Cách người dùng database đăng nhập | Password authentication | Thêm **IAM database authentication** khi muốn app đăng nhập bằng IAM role, không cần mật khẩu |

Với **Managed in AWS Secrets Manager**, RDS tự sinh mật khẩu, cất vào một secret, và mặc định **tự đổi mật khẩu 7 ngày một lần**. Không ai phải chép mật khẩu ra đâu cả; ai cần thì đọc secret, và quyền đọc được kiểm soát bằng IAM. Điều cần nhớ là vì mật khẩu sẽ đổi, app phải đọc lại secret khi đăng nhập bị từ chối (mục 7.1). Secret tốn khoảng 0,40 USD mỗi tháng. Lựa chọn này có một giới hạn quan trọng với PostgreSQL: database bật nó không tạo được read replica. Bài 29 sẽ gặp giới hạn này và chuyển sang secret tự quản lý.

##### 3.5. Instance configuration

![Instance configuration: Burstable classes (includes t classes) đang chọn; Instance type db.t4g.micro, 2 vCPUs, 1 GiB RAM]({{ site.baseurl }}/assets/images/post_251/console-08-instance-class.jpg)

Template Dev/Test chọn sẵn `db.m7g.large` (2 vCPU, 8 GiB RAM), giá 0,234 USD mỗi giờ ở Singapore, tức khoảng 170 USD mỗi tháng cho một máy. Chọn nhóm **Burstable classes** rồi `db.t4g.micro`. Dòng `t` hoạt động như EC2 ở Bài 12: có CPU credit, chạy nhanh khi cần trong thời gian ngắn, phù hợp với lab và app ít tải. Production thường dùng dòng `m` (cân bằng) hoặc `r` (nhiều RAM, vì database thích cache dữ liệu trong RAM).

##### 3.6. Storage

![Storage type General Purpose SSD (gp3); Allocated storage 20 GiB; Provisioned IOPS 3000 và Storage throughput 125 MiBps (không sửa được khi dưới 400 GiB)]({{ site.baseurl }}/assets/images/post_251/console-09-storage.jpg)

Mặc định là 200 GiB, đổi về **20 GiB**, mức thấp nhất. Mục **Additional storage configuration** bật sẵn **storage autoscaling** với ngưỡng 1.000 GiB; tôi giữ autoscaling nhưng hạ ngưỡng xuống 100 GiB.

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| Storage type | Loại ổ EBS dưới database | gp3 | io2 khi cần IOPS rất cao và ổn định (database lớn, nhiều ghi) |
| Allocated storage | Dung lượng ban đầu, tính tiền theo GiB mỗi tháng | 20 GiB | Theo dữ liệu thật cộng khoảng trống để tăng trưởng |
| Provisioned IOPS, throughput | Hiệu năng ổ. Với gp3 của RDS, dưới 400 GiB cố định ở 3.000 IOPS và 125 MiBps | Không sửa được | Từ 400 GiB trở lên mới tăng riêng được |
| Enable storage autoscaling | RDS tự tăng dung lượng khi còn dưới 10% chỗ trống | Bật | Nên luôn bật; hết chỗ là database ngừng ghi |
| Maximum storage threshold | Dung lượng tối đa autoscaling được tăng tới | 100 GiB | Đặt mức trần để một lỗi ghi log vô hạn không biến thành hoá đơn lớn |

Dung lượng RDS chỉ **tăng** được, không giảm được. Nếu lỡ tạo 200 GiB, cách duy nhất để quay về 20 GiB là tạo database mới và chuyển dữ liệu sang.

##### 3.7. Connectivity

![Compute resource: Don't connect to an EC2 compute resource; VPC todo-vpc; DB subnet group todo-db-private]({{ site.baseurl }}/assets/images/post_251/console-10-connectivity-vpc.jpg)

Console chọn sẵn **Default VPC**; đổi sang `todo-vpc`, và subnet group tự chuyển thành `todo-db-private`. VPC không đổi được sau khi tạo.

![Public access No; VPC security group: Choose existing, todo-db-sg]({{ site.baseurl }}/assets/images/post_251/console-11-public-sg.jpg)

![Availability Zone No preference; RDS Proxy chưa tích; Certificate authority rds-ca-rsa2048-g1 (default)]({{ site.baseurl }}/assets/images/post_251/console-12-az-proxy-ca.jpg)

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| Compute resource | Console tự tạo SG và rule để một máy EC2 cụ thể nối được tới database | Don't connect | Tiện khi thử nhanh với một máy; ở đây máy app thay đổi liên tục theo ASG, nên ta tự viết rule theo SG |
| VPC | VPC chứa database | `todo-vpc` | Không đổi được sau khi tạo |
| DB subnet group | Các subnet database được đặt vào | `todo-db-private` | |
| Public access | Có cấp IP public cho database không | **No** | Gần như không bao giờ chọn Yes cho production |
| VPC security group | Firewall của database | `todo-db-sg` (tạo ở mục 2.2) | Bỏ SG `default` mà console gắn sẵn |
| Availability Zone | AZ đặt database | No preference | Chọn cùng AZ với app nếu muốn tránh phí truyền dữ liệu giữa các AZ |
| RDS Proxy | Tạo kèm một proxy gom kết nối | Không | Bài 29 |
| Certificate authority | CA ký chứng chỉ TLS của database | `rds-ca-rsa2048-g1` | Khi client cần kiểm tra chứng chỉ theo một CA khác |
| Database port | Cổng của PostgreSQL | 5432 | Đổi cổng không làm database an toàn hơn đáng kể; SG mới là lớp chặn |

##### 3.8. Monitoring

![Database Insights - Standard (đang chọn), Advanced; Collect detailed database and per-query metrics; Retention period 7 days (free); AWS KMS key aws/rds]({{ site.baseurl }}/assets/images/post_251/console-13-monitoring.jpg)

**Database Insights Standard** (trước đây là Performance Insights) giữ số liệu chi tiết từng câu truy vấn trong 7 ngày, miễn phí; tôi giữ nguyên. Mục **Additional monitoring settings** bật sẵn **Enhanced Monitoring**:

![Enhanced Monitoring: Enable Enhanced monitoring đang tích, OS metrics granularity 60 seconds, Monitoring role: Create default role]({{ site.baseurl }}/assets/images/post_251/console-14-enhanced-monitoring.jpg)

Enhanced Monitoring đọc số liệu của hệ điều hành (từng tiến trình, bộ nhớ, ổ) thay vì chỉ số liệu từ phía hypervisor như CloudWatch thường. Nó cần một IAM role riêng và ghi vào CloudWatch Logs (có tính phí). Lab không cần nên tôi bỏ tích. Mục **Log exports** cho phép đẩy log của PostgreSQL lên CloudWatch Logs; Bài 47 sẽ dùng nó.

##### 3.9. Additional configuration

![Initial database name todo; DB parameter group default.postgres18; Enable encryption đang tích; AWS KMS key aws/rds]({{ site.baseurl }}/assets/images/post_251/console-15-db-options.jpg)

![Backup: Enable automated backup đang tích, Backup retention period 7 days, Backup window No preference, Copy tags to snapshots đang tích]({{ site.baseurl }}/assets/images/post_251/console-16-backup.jpg)

![Backup replication chưa tích; Enable auto minor version upgrade đang tích; Maintenance window No preference; Enable deletion protection chưa tích]({{ site.baseurl }}/assets/images/post_251/console-17-maintenance.jpg)

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| Initial database name | Tạo sẵn một database bên trong instance | `todo` | **Đừng để trống**: để trống thì RDS không tạo database nào ngoài `postgres`, và app phải tự tạo |
| DB parameter group | Bộ tham số của engine | `default.postgres18` | Tạo bộ riêng khi cần đổi tham số (mục 6.2) |
| Enable encryption | Mã hoá ổ, snapshot và backup bằng KMS | Bật | Luôn bật. **Không bật được sau khi tạo**; muốn mã hoá một database cũ phải chụp snapshot, chép snapshot có mã hoá, rồi khôi phục |
| AWS KMS key | Khoá dùng để mã hoá | `aws/rds` | Khoá của riêng bạn (Bài 35) khi cần chia sẻ snapshot sang tài khoản khác |
| Enable automated backup | Sao lưu tự động mỗi ngày cộng log giao dịch | Bật, 7 ngày | 1 tới 35 ngày. Đặt 0 là tắt sao lưu, và cũng tắt khả năng tạo read replica (Bài 29) |
| Backup window | Khung giờ chụp bản sao lưu hằng ngày | No preference | Chọn giờ ít tải |
| Copy tags to snapshots | Snapshot mang theo tag của database | Bật | |
| Backup replication | Chép bản sao lưu sang region khác | Không | Khi cần khôi phục ở region khác (Bài 51) |
| Auto minor version upgrade | Tự nâng phiên bản phụ (18.3 lên 18.4) trong maintenance window | Bật | Tắt khi muốn tự kiểm thử từng bản phụ trước |
| Maintenance window | Khung giờ hằng tuần RDS được áp bản vá; có thể làm database ngừng vài phút | No preference | Chọn giờ ít tải nhất |
| Deletion protection | Chặn xoá database | Tắt (lab) | **Bật cho production** |

Cuối form là ước tính chi phí. Với các lựa chọn trên, máy và ổ tốn khoảng 21 USD mỗi tháng (chưa tính backup vượt mức miễn phí và truyền dữ liệu):

![Estimated monthly costs: DB instance 18.25 USD, Storage 2.76 USD, Total 21.01 USD]({{ site.baseurl }}/assets/images/post_251/console-18-cost.jpg)

Nếu giữ nguyên các giá trị mặc định (Multi-AZ DB cluster với ba máy `db.m7g.large` cộng 200 GiB), hoá đơn sẽ là vài trăm USD mỗi tháng, gấp hơn hai mươi lần. Đó là lý do phải đọc kỹ form này. Bấm **Create database**. Console chuyển về danh sách với trạng thái **Creating**; quá trình này mất khoảng 5 tới 10 phút.

#### 4. Đọc lại database bằng CLI

Sau khoảng 9 phút, trạng thái chuyển sang **Available**. Trước khi kết nối, tôi đọc lại cấu hình bằng CLI để chắc rằng database đúng như đã chọn trên form, và để lấy hai thứ cần cho bước sau: endpoint và ARN của secret.

```bash
aws rds describe-db-instances --db-instance-identifier todo-db-console --query "DBInstances[0].{Status:DBInstanceStatus,
  Class:DBInstanceClass,Engine:EngineVersion,Endpoint:Endpoint.Address,Port:Endpoint.Port,AZ:AvailabilityZone,
  MultiAZ:MultiAZ,Storage:AllocatedStorage,MaxStorage:MaxAllocatedStorage,Public:PubliclyAccessible,
  Encrypted:StorageEncrypted,Backup:BackupRetentionPeriod,BackupWindow:PreferredBackupWindow,
  MaintWindow:PreferredMaintenanceWindow,DBName:DBName,Secret:MasterUserSecret.SecretArn}"
```

```json
{
    "Status": "available",
    "Class": "db.t4g.micro",
    "Engine": "18.3",
    "Endpoint": "todo-db-console.cx5xaf1mibdu.ap-southeast-1.rds.amazonaws.com",
    "Port": 5432,
    "AZ": "ap-southeast-1a",
    "MultiAZ": false,
    "Storage": 20,
    "MaxStorage": 100,
    "Public": false,
    "Encrypted": true,
    "Backup": 7,
    "BackupWindow": "17:49-18:19",
    "MaintWindow": "sat:20:21-sat:20:51",
    "DBName": "todo",
    "Secret": "arn:aws:secretsmanager:ap-southeast-1:111122223333:secret:rds!db-004b976e-5f66-47b4-9e0f-eee0bb485978-9T6yBB"
}
```

Mọi giá trị khớp với form. Hai khung giờ đáng chú ý: vì chọn **No preference**, RDS tự chọn ngẫu nhiên một khung, và giờ luôn tính theo **UTC**. `17:49-18:19` UTC là 00:49 tới 01:19 giờ Việt Nam, `sat:20:21` UTC là 03:21 sáng Chủ nhật giờ Việt Nam. Trong Terraform ở mục 6, tôi đặt rõ hai khung giờ này để biết trước khi nào database có thể bị restart.

Secret do RDS tạo có tên bắt đầu bằng `rds!`. Đọc thông tin của secret (không đọc giá trị):

```bash
SECRET_ARN=$(aws rds describe-db-instances --db-instance-identifier todo-db-console \
  --query "DBInstances[0].MasterUserSecret.SecretArn" --output text)
aws secretsmanager describe-secret --secret-id $SECRET_ARN \
  --query "{Name:Name,RotationEnabled:RotationEnabled,Days:RotationRules.AutomaticallyAfterDays,OwningService:OwningService,NextRotation:NextRotationDate}"
```

```json
{
    "Name": "rds!db-004b976e-5f66-47b4-9e0f-eee0bb485978",
    "RotationEnabled": true,
    "Days": 7,
    "OwningService": "rds",
    "NextRotation": "2026-12-21T06:59:59+07:00"
}
```

`OwningService: rds` nghĩa là secret này do RDS quản lý: RDS tạo nó, tự đổi mật khẩu 7 ngày một lần, và xoá nó khi xoá database. Bạn không cần (và không nên) sửa secret này bằng tay.

Endpoint là một tên DNS. Tra tên này từ laptop sẽ ra IP **private** của database, vì database không có IP public:

```bash
dig +short todo-db-console.cx5xaf1mibdu.ap-southeast-1.rds.amazonaws.com
```

```
10.0.10.44
```

IP `10.0.10.44` nằm trong subnet `todo-private-a`. App luôn kết nối bằng tên endpoint, không bằng IP: khi database restart, khôi phục hay failover (Bài 29), IP có thể đổi nhưng tên thì giữ nguyên.

#### 5. Kết nối từ laptop

Có endpoint và mật khẩu, bước tiếp theo là vào database bằng `psql` để xem bên trong. Laptop không tới thẳng IP `10.0.10.44` được, nên phải đi qua EC2 Instance Connect Endpoint đã tạo ở mục 2.3.

##### 5.1. Tunnel thẳng tới database: không được

EICE có lệnh `aws ec2-instance-connect open-tunnel`, mở một tunnel TCP từ một cổng trên laptop tới một IP private. Ý tưởng đầu tiên là mở tunnel thẳng tới cổng 5432 của database:

```bash
aws ec2-instance-connect open-tunnel --instance-connect-endpoint-id eice-0cc0cdc6b3bd86486 \
  --private-ip-address 10.0.10.44 --remote-port 5432 --local-port 15432
```

Lệnh báo đang lắng nghe, nhưng khi `psql` kết nối vào cổng 15432, tunnel lỗi ngay:

```
{"ErrorCode":"InvalidParameter","Message":"The specified RemotePort is not valid. Specify either 22 or 3389 as the RemotePort and retry your request."}
```

EICE chỉ mở tunnel tới cổng **22** (SSH) hoặc **3389** (RDP). Nó được thiết kế để vào máy EC2, không phải để vào một dịch vụ bất kỳ. Vì vậy ta đi hai chặng: EICE đưa SSH tới một máy app, rồi SSH **chuyển cổng** (port forwarding) từ laptop tới database, qua máy app đó. Máy app vốn đã được SG của database cho phép, nên không cần mở thêm gì phía database.

##### 5.2. SSH port forwarding qua máy app

Máy app không có key pair (Bài 18). EC2 Instance Connect giải quyết việc này bằng một **khoá tạm**: lệnh `send-ssh-public-key` đẩy một public key lên máy, có hiệu lực 60 giây, đủ để đăng nhập. Tôi gói các bước vào một script nhỏ:

```bash
#!/bin/bash
# db-forward.sh: chuyển cổng localhost:LPORT tới database, đi qua EICE và một máy app.
# Dùng: bash db-forward.sh <db-identifier> [cổng-local]
set -euo pipefail
DB=$1; LPORT=${2:-15432}
HOST=$(aws rds describe-db-instances --db-instance-identifier "$DB" --query "DBInstances[0].Endpoint.Address" --output text)
IID=$(aws ec2 describe-instances --filters Name=tag:Name,Values=todo-asg-tf-api Name=instance-state-name,Values=running \
  --query "Reservations[0].Instances[0].InstanceId" --output text)
KEY=$(mktemp -d)/key
ssh-keygen -q -t ed25519 -N "" -f "$KEY"
# EC2 Instance Connect: đẩy public key tạm lên máy, key chỉ dùng được trong 60 giây
aws ec2-instance-connect send-ssh-public-key --instance-id "$IID" --instance-os-user ec2-user \
  --ssh-public-key "file://$KEY.pub" --query Success
echo "localhost:$LPORT -> $IID -> $HOST:5432"
exec ssh -i "$KEY" -N -L "$LPORT:$HOST:5432" \
  -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o ServerAliveInterval=30 \
  -o ProxyCommand="aws ec2-instance-connect open-tunnel --instance-id %h" "ec2-user@$IID"
```

Dòng quan trọng là dòng cuối. `ProxyCommand` cho SSH đi qua EICE thay vì kết nối thẳng tới máy; `-L 15432:<endpoint>:5432` nghĩa là mọi kết nối vào cổng 15432 trên laptop được máy app chuyển tiếp tới cổng 5432 của database; `-N` nghĩa là không mở shell, chỉ chuyển cổng. Chạy script trong một cửa sổ terminal riêng và để nó chạy:

```bash
bash db-forward.sh todo-db-console 15432
```

```
true
localhost:15432 -> i-0a6a66d17e4302707 -> todo-db-console.cx5xaf1mibdu.ap-southeast-1.rds.amazonaws.com:5432
```

##### 5.3. Vào database bằng psql

Mật khẩu nằm trong secret. Tôi đọc nó vào biến môi trường `PGPASSWORD`, là biến mà `psql` tự dùng, và **không in nó ra màn hình**. Sau đó kết nối vào cổng 15432 trên laptop:

```bash
export PGPASSWORD=$(aws secretsmanager get-secret-value --secret-id "$SECRET_ARN" --query SecretString --output text \
  | python3 -c "import json,sys; print(json.load(sys.stdin)['password'])")
psql "host=localhost port=15432 dbname=todo user=todo_admin sslmode=require" \
  -c "select version();" -c "\conninfo" -c "select current_user, inet_server_addr();"
```

```
                                                   version
--------------------------------------------------------------------------------------------------------------
 PostgreSQL 18.3 on aarch64-unknown-linux-gnu, compiled by aarch64-unknown-linux-gnu-gcc (GCC) 12.4.0, 64-bit
(1 row)

            Connection Information
      Parameter       |         Value
----------------------+------------------------
 Database             | todo
 Client User          | todo_admin
 Host                 | localhost
 Host Address         | 127.0.0.1
 Server Port          | 15432
 Options              |
 Protocol Version     | 3.0
 Password Used        | true
 GSSAPI Authenticated | false
 Backend PID          | 1896
 SSL Connection       | true
 SSL Library          | OpenSSL
 SSL Protocol         | TLSv1.3
 SSL Key Bits         | 256
 SSL Cipher           | TLS_AES_256_GCM_SHA384
 SSL Compression      | false
 ALPN                 | postgresql
 Superuser            | off
 Hot Standby          | off
(19 rows)

 current_user | inet_server_addr
--------------+------------------
 todo_admin   | 10.0.10.44
(1 row)
```

Ba dòng đáng đọc. `aarch64` cho biết database chạy trên chip Graviton (chữ `g` trong `t4g`). `SSL Connection true` với `TLSv1.3` nghĩa là kết nối được mã hoá suốt từ `psql` tới database; SSH tunnel chỉ là đường đi, TLS vẫn nằm bên trong. `Superuser off` xác nhận master user **không** phải superuser của PostgreSQL, như phần thuật ngữ đã nói.

Thử kết nối không mã hoá, bằng `sslmode=disable`:

```bash
psql "host=localhost port=15432 dbname=todo user=todo_admin sslmode=disable" -c "select 1"
```

```
psql: error: connection to server at "localhost" (127.0.0.1), port 15432 failed: FATAL:  no pg_hba.conf entry for host "10.0.11.187", user "todo_admin", database "todo", no encryption
```

Database từ chối. Từ PostgreSQL 15, RDS đặt sẵn tham số `rds.force_ssl = 1`, nghĩa là mọi kết nối phải dùng TLS. Thông báo lỗi cũng cho thấy database nhìn thấy kết nối đến từ `10.0.11.187`, là IP private của máy app đang chuyển cổng, không phải từ laptop.

##### 5.4. Master user được làm gì

Trên một PostgreSQL tự cài, tài khoản `postgres` là superuser, làm được mọi thứ. Trên RDS, AWS giữ quyền superuser cho mình để quản lý database, và master user nhận role `rds_superuser` cùng một số role có sẵn của PostgreSQL:

```bash
psql "host=localhost port=15432 dbname=todo user=todo_admin sslmode=require" \
  -c "select r.rolname from pg_roles r where pg_has_role('todo_admin', r.oid, 'member') order by 1;" \
  -c "show max_connections;" -c "show shared_buffers;"
```

```
           rolname
-----------------------------
 pg_checkpoint
 pg_create_subscription
 pg_database_owner
 pg_maintain
 pg_monitor
 pg_read_all_data
 pg_read_all_settings
 pg_read_all_stats
 pg_signal_backend
 pg_stat_scan_tables
 pg_use_reserved_connections
 pg_write_all_data
 rds_password
 rds_replication
 rds_superuser
 todo_admin
(16 rows)

 max_connections
-----------------
 79
(1 row)

 shared_buffers
----------------
 184632kB
(1 row)
```

`rds_superuser` cho phép tạo user, tạo database, cài extension trong danh sách RDS hỗ trợ, đọc và ghi mọi bảng. Những việc cần superuser thật, như đọc file trên đĩa của máy chủ hay cài extension ngoài danh sách, không làm được. Trong thực tế, app nên dùng một user riêng chỉ có quyền trên database của nó; Bài 34 sẽ tạo user đó và để Secrets Manager quản lý mật khẩu của nó. Ở bài này, app tạm dùng master user để tập trung vào phần kết nối.

Hai tham số cuối cho thấy RDS tự tính cấu hình theo cỡ máy. `max_connections` là **79**: với `db.t4g.micro` (1 GiB RAM), RDS tính số kết nối tối đa từ bộ nhớ của máy. Đây là giới hạn cần nhớ khi nhiều máy app cùng mở kết nối; Bài 29 sẽ dùng RDS Proxy để gom kết nối. `shared_buffers` khoảng 180 MB, tức một phần tư bộ nhớ, đúng khuyến nghị thường gặp cho PostgreSQL. Mục 6.2 sẽ xem các công thức này nằm ở đâu.

##### 5.5. Kiểm tra chứng chỉ của database: verify-full

Mục 5.3 dùng `sslmode=require`: kết nối được mã hoá, nhưng `psql` **không kiểm tra** chứng chỉ của server có đúng là của database này không. Nếu có kẻ đứng giữa giả làm database, `require` vẫn chấp nhận. Trang chi tiết của database trên console gợi ý cách chặt hơn: tải bộ chứng chỉ gốc của RDS và dùng `sslmode=verify-full`. Tôi thử phần này với database `todo-db-tf` tạo bằng Terraform ở mục 6, chuyển cổng về 15433 bằng `bash db-forward.sh todo-db-tf 15433`; cách làm với database tạo trên console giống hệt.

```bash
curl -s -o global-bundle.pem https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem
psql "host=localhost port=15433 dbname=todo user=todo_admin sslmode=verify-full sslrootcert=global-bundle.pem" -c "select 1"
```

```
psql: error: connection to server at "localhost" (127.0.0.1), port 15433 failed: server certificate for "todo-db-tf.cx5xaf1mibdu.ap-southeast-1.rds.amazonaws.com" does not match host name "localhost"
```

`verify-full` kiểm tra hai điều: chứng chỉ được ký bởi CA trong file bundle, và **tên** trên chứng chỉ khớp với tên mà client kết nối tới. Qua tunnel, client kết nối tới `localhost`, nên tên không khớp. Cách sửa là cho `psql` biết tên thật của database bằng `host`, còn địa chỉ thật để kết nối thì đặt trong `hostaddr`:

```bash
psql "host=todo-db-tf.cx5xaf1mibdu.ap-southeast-1.rds.amazonaws.com hostaddr=127.0.0.1 port=15433 dbname=todo \
  user=todo_admin sslmode=verify-full sslrootcert=global-bundle.pem" \
  -c "select ssl, version from pg_stat_ssl where pid = pg_backend_pid();"
```

```
 ssl | version
-----+---------
 t   | TLSv1.3
(1 row)
```

App trong bài dùng `sslmode=require` vì máy app không ra được Internet để tải bundle và lab muốn giữ user data ngắn gọn. Với production, nên đóng gói `global-bundle.pem` cùng app hoặc vào AMI, rồi dùng `verify-full`.

#### 6. Database bằng Terraform

Database tạo trên console đã giúp ta hiểu từng tham số. Phần này tạo database dùng thật cho app, `todo-db-tf`, bằng một stack Terraform mới `infra/db`, tách khỏi stack `infra/asg`. Tách stack vì database sống lâu hơn máy app: ta sẽ còn `destroy` và `apply` stack app nhiều lần, nhưng không muốn database (và dữ liệu) bị xoá theo.

##### 6.1. Stack infra/db

Stack đọc VPC, subnet private và SG của máy app bằng data source, rồi tạo subnet group, SG, parameter group và database. Mọi giá trị đều là các lựa chọn đã giải thích ở mục 3:

```hcl
data "aws_vpc" "main" {
  tags = { Name = "todo-vpc" }
}

data "aws_subnets" "private" {
  filter {
    name   = "vpc-id"
    values = [data.aws_vpc.main.id]
  }
  tags = { Name = "todo-private-*" }
}

# SG của máy app (stack infra/asg): chỉ nó được nối tới database.
data "aws_security_group" "app" {
  name   = "todo-asg-app-sg"
  vpc_id = data.aws_vpc.main.id
}

# ---------- Mạng: database chỉ nằm trong subnet private ----------
resource "aws_db_subnet_group" "todo" {
  name        = "todo-db-tf"
  description = "Private subnets for the todo database"
  subnet_ids  = data.aws_subnets.private.ids
}

resource "aws_security_group" "db" {
  name        = "todo-db-tf-sg"
  description = "PostgreSQL 5432 from the todo app and the admin endpoint"
  vpc_id      = data.aws_vpc.main.id
  tags        = { Name = "todo-db-tf-sg" }
}

resource "aws_vpc_security_group_ingress_rule" "db_from_app" {
  security_group_id            = aws_security_group.db.id
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
  referenced_security_group_id = data.aws_security_group.app.id
}

# ---------- Tham số của engine ----------
resource "aws_db_parameter_group" "todo" {
  name        = "todo-pg18-tf"
  family      = "postgres18"
  description = "todo: log slow queries, require TLS"

  # Ghi log mọi câu lệnh chạy lâu hơn 500 ms
  parameter {
    name  = "log_min_duration_statement"
    value = "500"
  }

  # Không cần đặt rds.force_ssl: từ PostgreSQL 15, mặc định của RDS đã là 1
  # (từ chối mọi kết nối không mã hoá).
}

# ---------- Database ----------
resource "aws_db_instance" "todo" {
  identifier     = "todo-db-tf"
  engine         = "postgres"
  engine_version = "18"
  instance_class = var.instance_class

  db_name  = "todo"
  username = "todo_admin"
  # Mật khẩu do RDS tạo và cất trong Secrets Manager; Terraform không bao giờ thấy nó.
  manage_master_user_password = true

  allocated_storage     = 20
  max_allocated_storage = 100 # storage autoscaling: tự tăng tới 100 GiB khi gần đầy
  storage_type          = "gp3"
  storage_encrypted     = true

  db_subnet_group_name   = aws_db_subnet_group.todo.name
  vpc_security_group_ids = [aws_security_group.db.id]
  publicly_accessible    = false
  multi_az               = var.multi_az

  parameter_group_name       = aws_db_parameter_group.todo.name
  auto_minor_version_upgrade = true
  maintenance_window         = "sun:19:00-sun:20:00" # 02:00-03:00 giờ Việt Nam, sáng thứ Hai

  backup_retention_period = 7
  backup_window           = "18:00-18:30" # 01:00-01:30 giờ Việt Nam
  copy_tags_to_snapshot   = true

  # Lab: xoá được ngay, không chụp snapshot cuối. Production: đặt ngược lại.
  deletion_protection = false
  skip_final_snapshot = true
  apply_immediately   = true
}
```

Ba điểm khác với bản console. Thứ nhất, hai khung giờ được đặt rõ thay vì để RDS chọn ngẫu nhiên, và phải nằm trong giờ UTC; khung backup và khung maintenance không được chồng lên nhau. Thứ hai, `apply_immediately = true` khiến mọi thay đổi (ví dụ đổi cỡ máy) được áp ngay; mặc định là `false`, thay đổi chờ tới maintenance window tiếp theo, an toàn hơn cho production. Thứ ba, `manage_master_user_password = true` tương đương với lựa chọn **Managed in AWS Secrets Manager**: Terraform không biết mật khẩu, nên mật khẩu không nằm trong Terraform state. Nếu dùng tham số `password` thay vào đó, mật khẩu sẽ nằm dạng chữ thường trong file state.

File `endpoints.tf` tạo interface endpoint cho Secrets Manager đã nói ở mục 1.2:

```hcl
# ---------- Interface endpoint cho Secrets Manager ----------
# Máy app nằm trong subnet private, không có NAT (Bài 15), nên không gọi được
# secretsmanager.ap-southeast-1.amazonaws.com qua Internet. Endpoint đặt một ENI
# trong mỗi subnet private; nhờ private DNS, tên dịch vụ trỏ về IP của ENI đó.
resource "aws_security_group" "endpoints" {
  name        = "todo-endpoints-sg"
  description = "HTTPS from the todo app to VPC interface endpoints"
  vpc_id      = data.aws_vpc.main.id
  tags        = { Name = "todo-endpoints-sg" }
}

resource "aws_vpc_security_group_ingress_rule" "endpoints_from_app" {
  security_group_id            = aws_security_group.endpoints.id
  ip_protocol                  = "tcp"
  from_port                    = 443
  to_port                      = 443
  referenced_security_group_id = data.aws_security_group.app.id
}

resource "aws_vpc_endpoint" "secretsmanager" {
  vpc_id              = data.aws_vpc.main.id
  service_name        = "com.amazonaws.${var.region}.secretsmanager"
  vpc_endpoint_type   = "Interface"
  subnet_ids          = data.aws_subnets.private.ids
  security_group_ids  = [aws_security_group.endpoints.id]
  private_dns_enabled = true
  tags                = { Name = "todo-secretsmanager" }
}
```

`private_dns_enabled = true` là chi tiết quan trọng nhất: nhờ nó, tên `secretsmanager.ap-southeast-1.amazonaws.com` khi tra từ trong VPC trả về IP private của endpoint, nên code của app (boto3) không phải đổi gì. Endpoint cũng có SG riêng, chỉ nhận cổng 443 từ máy app.

Cuối cùng là `outputs.tf`, để stack `infra/asg` lấy endpoint và ARN của secret:

```hcl
output "endpoint" { value = aws_db_instance.todo.address }
output "secret_arn" { value = aws_db_instance.todo.master_user_secret[0].secret_arn }
output "db_sg_id" { value = aws_security_group.db.id }
output "port" { value = aws_db_instance.todo.port }
```

Chạy `terraform init` và `terraform apply` trong thư mục `infra/db`:

```
aws_db_subnet_group.todo: Creation complete after 1s [id=todo-db-tf]
aws_db_parameter_group.todo: Creation complete after 1s [id=todo-pg18-tf]
aws_security_group.db: Creation complete after 2s [id=sg-0accb138d6884804b]
aws_security_group.endpoints: Creation complete after 2s [id=sg-00956416c359e0ad7]
aws_vpc_security_group_ingress_rule.db_from_app: Creation complete after 0s [id=sgr-0dc892b0e58ce4d07]
aws_vpc_security_group_ingress_rule.endpoints_from_app: Creation complete after 0s [id=sgr-0d7e5dc6a7cfe9a2c]
aws_vpc_endpoint.secretsmanager: Creation complete after 33s [id=vpce-000209e81f478716e]
aws_db_instance.todo: Creation complete after 9m2s [id=db-7SQ7HPRJAC6ESAWM47GR63SVKI]
```

Database mất 9 phút 2 giây, phần còn lại chỉ vài giây. (Lần `apply` đầu của tôi có thêm hai rule cho đường tunnel thẳng ở mục 5.1; sau khi biết EICE không hỗ trợ cổng 5432, tôi đã bỏ chúng khỏi code, nên các dòng trên chỉ giữ những resource còn lại.)

##### 6.2. Parameter group: static và dynamic

Mỗi DB instance gắn với một parameter group. Bộ mặc định (`default.postgres18`) không sửa được, nên muốn đổi tham số nào, phải tạo bộ riêng như `todo-pg18-tf` ở trên. Một bộ riêng chỉ cần khai báo những tham số muốn khác mặc định; các tham số còn lại vẫn theo mặc định của family `postgres18`.

Mỗi tham số có một **apply type**. Tham số **dynamic** có hiệu lực ngay khi sửa, không cần restart. Tham số **static** chỉ có hiệu lực sau khi database **reboot**; trong lúc chờ, trạng thái của parameter group trên database là `pending-reboot`. Xem bốn tham số đã gặp:

```bash
aws rds describe-db-parameters --db-parameter-group-name todo-pg18-tf --query "Parameters[?ParameterName==\`log_min_duration_statement\`
  || ParameterName==\`rds.force_ssl\` || ParameterName==\`max_connections\` || ParameterName==\`shared_buffers\`].[ParameterName,
  ParameterValue,ApplyType,Source]" --output table
```

```
----------------------------------------------------------------------------------------------------
|                                       DescribeDBParameters                                       |
+-----------------------------+-----------------------------------------------+----------+---------+
|  log_min_duration_statement |  500                                          |  dynamic |  user   |
|  max_connections            |  LEAST({DBInstanceClassMemory/9531392},5000)  |  static  |  system |
|  rds.force_ssl              |  1                                            |  dynamic |  system |
|  shared_buffers             |  {DBInstanceClassMemory/32768}                |  static  |  system |
+-----------------------------+-----------------------------------------------+----------+---------+
```

Bảng trả lời câu hỏi ở mục 5.4. `max_connections` và `shared_buffers` không phải con số cố định mà là **công thức** theo `DBInstanceClassMemory`, bộ nhớ của máy trừ phần dành cho hệ điều hành. Đổi cỡ máy, hai giá trị tự đổi theo. Cột `Source` cho biết giá trị do bạn đặt (`user`) hay mặc định (`system`). `rds.force_ssl` là `1` ngay từ mặc định, nên ta không cần khai báo nó.

`log_min_duration_statement` là dynamic, nên có hiệu lực ngay. Thử một câu lệnh nhanh và một câu lệnh chậm, rồi đọc log của database:

```bash
psql "$CONN" -c "show log_min_duration_statement;" -c "select pg_sleep(0.2);" -c "select pg_sleep(0.8);"
F=$(aws rds describe-db-log-files --db-instance-identifier todo-db-tf --query "DescribeDBLogFiles[-1].LogFileName" --output text)
aws rds download-db-log-file-portion --db-instance-identifier todo-db-tf --log-file-name $F --output text | grep duration
```

```
2026-12-13 05:37:34 UTC::@:[1359]:LOG:  parameter "log_min_duration_statement" changed to "500"
2026-12-13 05:54:07 UTC:10.0.11.25(54788):todo_admin@todo:[2181]:LOG:  duration: 804.240 ms  statement: select pg_sleep(0.8);
```

Chỉ câu lệnh 0,8 giây được ghi, câu 0,2 giây thì không. Dòng đầu cho thấy database nhận tham số mới ngay khi được tạo. Đây là cách đơn giản nhất để tìm câu truy vấn chậm; Bài 47 sẽ đẩy log này lên CloudWatch Logs để tìm kiếm dễ hơn.

Có một chi tiết về `pending-reboot` mà tôi gặp trong lúc làm lab. Bản đầu của stack có khai báo `rds.force_ssl = 1`. Vì giá trị này trùng mặc định, AWS ghi nhận nó với apply method `pending-reboot`, còn Terraform muốn `immediate`, nên lần `plan` nào cũng báo có thay đổi. Tôi bỏ tham số khỏi code. Việc **xoá** một tham số khỏi parameter group khiến database chuyển sang `pending-reboot`, nên phải reboot một lần; mục 7.5 tận dụng lần reboot đó để xem app phản ứng ra sao.

#### 7. Nối API vào database

Database đã sẵn sàng, phần này chuyển API từ file JSON sang PostgreSQL. Có ba việc: sửa code, cho máy app quyền đọc secret, và đưa endpoint cùng ARN của secret vào cấu hình của máy.

##### 7.1. Code: đọc secret, kết nối, tự đọc lại khi mật khẩu đổi

App là file Python của Bài 4, chỉ dùng thư viện chuẩn. Bản v3 thêm hai thư viện có sẵn trong kho của Amazon Linux 2023: `psycopg2` để nói chuyện với PostgreSQL và `boto3` để đọc secret. Khi có biến môi trường `DB_HOST`, app dùng PostgreSQL; không có thì vẫn ghi file như cũ, nên chạy trên laptop vẫn đơn giản.

```python
# Bài 28: PostgreSQL trên RDS. Mật khẩu không nằm trong biến môi trường mà trong
# Secrets Manager (RDS tự tạo secret); app đọc secret bằng IAM role của máy.
DB_HOST = os.environ.get("DB_HOST")
DB_READ_HOST = os.environ.get("DB_READ_HOST") or DB_HOST  # Bài 29: đọc từ read replica
DB_NAME = os.environ.get("DB_NAME", "todo")
DB_SECRET_ARN = os.environ.get("DB_SECRET_ARN")

db_auth = None
if DB_HOST:
    import psycopg2  # gói python3-psycopg2 của Amazon Linux 2023

    if DB_SECRET_ARN:
        import boto3
        sm = boto3.client("secretsmanager", region_name=os.environ.get("AWS_REGION", "ap-southeast-1"))


def read_db_auth():
    """Lấy username/password. RDS tự đổi mật khẩu trong secret (mặc định 7 ngày một lần),
    nên app đọc lại secret mỗi khi đăng nhập bị từ chối."""
    global db_auth
    if DB_SECRET_ARN:
        db_auth = json.loads(sm.get_secret_value(SecretId=DB_SECRET_ARN)["SecretString"])
    else:
        db_auth = {"username": os.environ["DB_USER"], "password": os.environ["DB_PASSWORD"]}


def db_connect(host):
    # Mỗi request một kết nối: đơn giản, và tự nối lại sau khi database failover (Bài 29).
    # sslmode=require: dữ liệu giữa app và RDS luôn được mã hoá.
    if db_auth is None:
        read_db_auth()
    for attempt in (1, 2):
        try:
            return psycopg2.connect(host=host, dbname=DB_NAME, user=db_auth["username"],
                                    password=db_auth["password"], sslmode="require", connect_timeout=3)
        except psycopg2.OperationalError as e:
            if attempt == 1 and "password authentication failed" in str(e):
                print("db: password rejected, reading the secret again", flush=True)
                read_db_auth()
            else:
                raise


def db_init():
    with db_connect(DB_HOST) as conn, conn.cursor() as cur:
        cur.execute("""CREATE TABLE IF NOT EXISTS todos (
                           id         SERIAL PRIMARY KEY,
                           title      TEXT   NOT NULL,
                           created_at BIGINT NOT NULL)""")


ATTACH_PATH = re.compile(r"^/api/todos/(\d+)/attachments$")
```

Hàm `db_connect` có vòng thử hai lần vì một lý do cụ thể: secret được đổi mật khẩu 7 ngày một lần. App đọc secret một lần lúc đầu rồi giữ trong bộ nhớ; sau khi mật khẩu đổi, lần kết nối kế tiếp sẽ bị từ chối với lỗi `password authentication failed`. Lúc đó app đọc lại secret và thử lại đúng một lần. Lỗi khác (database đang restart, mạng chập chờn) thì không thử lại mà báo lỗi ngay.

Đọc và ghi todo dùng câu SQL có tham số (`%s`), không ghép chuỗi, để tránh SQL injection. Khi database không trả lời, request trả về **503** với thông báo rõ ràng thay vì làm app chết:

```python
def add_todo(title):
    created = int(time.time())
    if DB_HOST:
        conn = db_connect(DB_HOST)
        try:
            with conn, conn.cursor() as cur:  # "with conn": commit khi xong, rollback khi lỗi
                cur.execute("INSERT INTO todos (title, created_at) VALUES (%s, %s) RETURNING id",
                            (title, created))
                return {"id": cur.fetchone()[0], "title": title, "created_at": created}
        finally:
            conn.close()
    todos = load()
    todo = {"id": len(todos) + 1, "title": title, "created_at": created}
    todos.append(todo)
    save(todos)
    return todo


# Trong do_POST:
    try:
        todo = add_todo(title)
    except Exception as e:  # database không trả lời: báo 503 thay vì làm sập request
        print(f"db error: {e!r}", flush=True)
        return self.send_json(503, {"error": "database không sẵn sàng"})
```

##### 7.2. IAM role cho máy app

Máy app cần quyền `secretsmanager:GetSecretValue` trên đúng một secret. Tới giờ, máy app của stack `infra/asg` chưa có IAM role nào, vì chưa cần gọi API của AWS. File `iam.tf` mới tạo role, policy và instance profile:

```hcl
# Bài 28: máy app cần một IAM role để đọc secret mật khẩu database.
# Không có access key nào: máy nhận credential tạm thời qua instance profile (Bài 13).
data "aws_iam_policy_document" "ec2_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["ec2.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "app" {
  name               = "todo-asg-app-role"
  assume_role_policy = data.aws_iam_policy_document.ec2_assume.json
}

# Chỉ đúng một quyền: đọc đúng secret của database (khi đã có database)
data "aws_iam_policy_document" "read_db_secret" {
  count = var.db_secret_arn == "" ? 0 : 1
  statement {
    actions   = ["secretsmanager:GetSecretValue"]
    resources = [var.db_secret_arn]
  }
}

resource "aws_iam_role_policy" "read_db_secret" {
  count  = var.db_secret_arn == "" ? 0 : 1
  name   = "read-db-secret"
  role   = aws_iam_role.app.id
  policy = data.aws_iam_policy_document.read_db_secret[0].json
}

resource "aws_iam_instance_profile" "app" {
  name = "todo-asg-app-profile"
  role = aws_iam_role.app.name
}
```

Policy chỉ cho một hành động trên một ARN cụ thể, đúng nguyên tắc **least privilege** của Bài 6. `count` khiến policy chỉ được tạo khi đã có ARN của secret, để stack vẫn chạy được trước khi có database. Không có access key nào: máy nhận credential tạm qua instance profile, và boto3 tự tìm credential đó (Bài 13).

Launch template gắn instance profile và truyền thêm ba giá trị vào user data:

```hcl
resource "aws_launch_template" "api" {
  name                   = "todo-api-tf-lt"
  image_id               = data.aws_ssm_parameter.al2023_arm.insecure_value
  instance_type          = "t4g.micro"
  vpc_security_group_ids = [aws_security_group.app.id]

  # Bài 28: máy nhận IAM role qua instance profile, để đọc secret của database
  iam_instance_profile {
    arn = aws_iam_instance_profile.app.arn
  }

  user_data = base64encode(templatefile("${path.module}/userdata.sh.tftpl", {
    app_py        = file("${path.module}/../../api/app.py")
    app_version   = var.app_version
    db_host       = var.db_host
    db_secret_arn = var.db_secret_arn
    region        = var.region
  }))

  # ... (phần còn lại giữ nguyên như Bài 18)
}
```

User data cài hai thư viện, rồi thêm ba biến vào file cấu hình của service. Các khối `%{ if ... }` là cú pháp điều kiện của `templatefile`: khi chưa có database, các dòng này không xuất hiện.

```bash
#!/bin/bash
# User data: cài todo API thành một service systemd. Chạy một lần, bằng root.
set -euo pipefail

# 1. User riêng cho app: không đăng nhập được, không phải root
useradd --system --no-create-home --shell /sbin/nologin todo
mkdir -p /opt/todo /var/lib/todo
chown todo:todo /var/lib/todo

%{ if db_host != "" ~}
# Bài 28: thư viện PostgreSQL và AWS SDK, cài từ kho của Amazon Linux
# (đi qua S3 gateway endpoint, không cần NAT)
dnf install -y python3-psycopg2 python3-boto3

%{ endif ~}
# 2. Code (chính là api/app.py của Bài 4)
cat > /opt/todo/app.py <<'PY'
${app_py}
PY

# 3. Cấu hình, tách khỏi code
cat > /etc/todo-api.env <<'ENV'
PORT=8000
DATA_FILE=/var/lib/todo/todos.json
APP_VERSION=${app_version}
%{ if db_host != "" ~}
DB_HOST=${db_host}
DB_SECRET_ARN=${db_secret_arn}
AWS_REGION=${region}
%{ endif ~}
ENV
```

`dnf install` chạy được dù máy không có NAT, vì kho của Amazon Linux 2023 nằm trên S3 và VPC đã có S3 gateway endpoint (Bài 15). Hai biến `db_host` và `db_secret_arn` có mặc định là chuỗi rỗng trong `variables.tf`. Giá trị thật lấy từ output của stack `infra/db`, ghi vào `terraform.tfvars` của stack `infra/asg`, cùng `app_version` mới:

```bash
cd infra/asg
cat > terraform.tfvars <<EOF
app_version   = "v3"
domain        = "example.com"
db_host       = "$(terraform -chdir=../db output -raw endpoint)"
db_secret_arn = "$(terraform -chdir=../db output -raw secret_arn)"
EOF
terraform plan -out tfplan
```

```
  # aws_autoscaling_group.api will be updated in-place
  # aws_iam_instance_profile.app will be created
  # aws_iam_role.app will be created
  # aws_iam_role_policy.read_db_secret[0] will be created
  # aws_launch_template.api will be updated in-place
Plan: 3 to add, 2 to change, 0 to destroy.
```

Launch template có phiên bản mới, và như ở Bài 18, Auto Scaling Group được cấu hình để tự chạy **instance refresh** khi launch template đổi: thay từng máy cũ bằng máy mới chạy v3.

```bash
terraform apply tfplan
```

```
aws_iam_role.app: Creation complete after 2s [id=todo-asg-app-role]
aws_iam_role_policy.read_db_secret[0]: Creation complete after 1s [id=todo-asg-app-role:read-db-secret]
aws_iam_instance_profile.app: Creation complete after 8s [id=todo-asg-app-profile]
aws_launch_template.api: Modifications complete after 6s [id=lt-0565f1de2f500c97f]
aws_autoscaling_group.api: Modifications complete after 1s [id=todo-api-tf-asg]
Apply complete! Resources: 3 added, 2 changed, 0 destroyed.
```

Instance refresh mất 287 giây. Trong lúc đó, tôi SSH vào một máy mới (qua EICE như mục 5.2) và thấy máy đang bận ở bước cài thư viện, app chưa chạy nên target group đánh dấu máy là `unhealthy` trong vài phút đầu:

```
root        2040 95.6 50.5 1159332 471504 ?      R    05:46   0:22 /usr/bin/python3 /usr/bin/dnf install -y python3-psycopg2 python3-boto3
```

`dnf` dùng 95% CPU và một nửa trong 1 GiB RAM của `t4g.micro` để xử lý danh sách gói. Vì instance refresh chỉ thay máy cũ khi máy mới đã healthy, API không bị gián đoạn. Đây cũng là lý do production thường cài sẵn thư viện vào AMI (Bài 18) thay vì cài lúc boot: máy mới sẵn sàng nhanh hơn, và không phụ thuộc vào kho gói lúc scale.

##### 7.3. Mọi máy cùng thấy một dữ liệu

Gọi API qua CloudFront, như trình duyệt sẽ gọi:

```bash
for i in 1 2 3 4; do curl -s https://todo.example.com/api/info; echo; done
```

```
{"version": "v3", "host": "ip-10-0-10-250.ap-southeast-1.compute.internal", "attachments": false, "storage": "postgres"}
{"version": "v3", "host": "ip-10-0-11-25.ap-southeast-1.compute.internal", "attachments": false, "storage": "postgres"}
{"version": "v3", "host": "ip-10-0-10-250.ap-southeast-1.compute.internal", "attachments": false, "storage": "postgres"}
{"version": "v3", "host": "ip-10-0-10-250.ap-southeast-1.compute.internal", "attachments": false, "storage": "postgres"}
```

Cả hai máy đều chạy v3 với `storage: postgres`. Thêm hai todo rồi đọc lại bốn lần:

```bash
curl -s -X POST https://todo.example.com/api/todos -H "Content-Type: application/json" -d '{"title": "Lưu trong RDS"}'
curl -s -X POST https://todo.example.com/api/todos -H "Content-Type: application/json" -d '{"title": "Máy nào cũng thấy"}'
for i in 1 2 3 4; do curl -s https://todo.example.com/api/todos; echo; done
```

```
[{"id": 1, "title": "Lưu trong RDS", "created_at": 1797141071}, {"id": 2, "title": "Máy nào cũng thấy", "created_at": 1797141072}]
[{"id": 1, "title": "Lưu trong RDS", "created_at": 1797141071}, {"id": 2, "title": "Máy nào cũng thấy", "created_at": 1797141072}]
[{"id": 1, "title": "Lưu trong RDS", "created_at": 1797141071}, {"id": 2, "title": "Máy nào cũng thấy", "created_at": 1797141072}]
[{"id": 1, "title": "Lưu trong RDS", "created_at": 1797141071}, {"id": 2, "title": "Máy nào cũng thấy", "created_at": 1797141072}]
```

Bốn lần đọc, dù rơi vào máy nào, đều ra cùng một danh sách. Vấn đề mở đầu bài đã được giải quyết. Kiểm tra trực tiếp trong database qua `psql`:

```
$ psql "host=localhost port=15433 dbname=todo user=todo_admin sslmode=require" -c "\d todos" -c "select * from todos;" -c "select client_addr, usename, ssl, count(*) from pg_stat_activity join pg_stat_ssl using (pid) where datname = 'todo' group by 1,2,3;"
                              Table "public.todos"
   Column   |  Type   | Collation | Nullable |              Default              
------------+---------+-----------+----------+-----------------------------------
 id         | integer |           | not null | nextval('todos_id_seq'::regclass)
 title      | text    |           | not null | 
 created_at | bigint  |           | not null | 
Indexes:
    "todos_pkey" PRIMARY KEY, btree (id)

 id |       title       | created_at 
----+-------------------+------------
  1 | Lưu trong RDS     | 1797141071
  2 | Máy nào cũng thấy | 1797141072
(2 rows)

 client_addr |  usename   | ssl | count 
-------------+------------+-----+-------
 10.0.11.25  | todo_admin | t   |     1
(1 row)
```

Bảng `todos` do app tự tạo khi khởi động (`CREATE TABLE IF NOT EXISTS`). Câu truy vấn cuối cho thấy kết nối đang mở từ máy app `10.0.11.25`, có TLS (`ssl = t`).

##### 7.4. Khi mật khẩu đổi

Đoạn code đọc lại secret ở mục 7.1 chỉ có ích nếu nó thật sự chạy đúng. Không cần chờ 7 ngày: yêu cầu Secrets Manager đổi mật khẩu ngay.

```bash
aws secretsmanager rotate-secret --secret-id $SECRET_ARN --query VersionId --output text
```

```
c1339829-1705-447e-8e61-43e73a45aa7f
```

Rotation diễn ra bất đồng bộ. Trong lúc đó secret có hai phiên bản: `AWSCURRENT` là mật khẩu đang dùng, `AWSPENDING` là mật khẩu mới đang được áp vào database. Với lab của tôi, lệnh gọi lúc 12:51:22 và rotation xong lúc 12:52:29, tức khoảng một phút. Khi xong, phiên bản mới trở thành `AWSCURRENT`, phiên bản cũ thành `AWSPREVIOUS`:

```
21b8767c-0ce0-4c66-8134-0ee235a99329	AWSPREVIOUS
c1339829-1705-447e-8e61-43e73a45aa7f	AWSCURRENT,AWSPENDING
```

Gọi API ngay sau đó, rồi đọc log của service trên cả hai máy:

```
$ for i in 1 2 3 4 5 6; do curl -s -o /dev/null -w "%{http_code} " https://todo.example.com/api/todos; done; echo
200 200 200 200 200 200 
# i-09bbcd6a95c0e0461: sudo journalctl -u todo-api | grep -E 'listening|password|db error'
todo API v3 listening on 0.0.0.0:8000, storage: postgres todo-db-tf.cx5xaf1mibdu.ap-southeast-1.rds.amazonaws.com, attachments bucket: -
db: password rejected, reading the secret again
# i-09160db63bb4c93a2: sudo journalctl -u todo-api | grep -E 'listening|password|db error'
todo API v3 listening on 0.0.0.0:8000, storage: postgres todo-db-tf.cx5xaf1mibdu.ap-southeast-1.rds.amazonaws.com, attachments bucket: -
db: password rejected, reading the secret again
```

Mọi request đều trả 200. Log của từng máy cho thấy đúng điều mong đợi: lần kết nối đầu sau rotation bị từ chối vì mật khẩu cũ, app đọc lại secret, kết nối lại thành công, và người dùng không thấy lỗi nào. Nếu không có đoạn code thử lại, mọi request sau rotation sẽ trả 503 cho tới khi máy app được restart.

##### 7.5. Khi database restart

Mục 6.2 để lại parameter group ở trạng thái `pending-reboot`. Tôi reboot database, đồng thời ở một terminal khác gọi API liên tục mỗi 2 giây:

```bash
aws rds reboot-db-instance --db-instance-identifier todo-db-tf --query "DBInstance.DBInstanceStatus"
```

```
"rebooting"
```

```bash
while true; do echo "$(date +%T) $(curl -s -o /dev/null -w "%{http_code}" https://todo.example.com/api/todos)"; sleep 2; done
```

Vòng lặp chạy vài phút; dưới đây chỉ giữ những dòng mà mã trả về thay đổi:

```
12:57:05 200
12:57:16 503
12:57:25 200
```

API trả 503 trong khoảng 10 giây rồi tự trở lại 200. Mỗi request mở một kết nối mới, nên khi database lên lại, request kế tiếp kết nối được ngay mà không cần restart app. Các sự kiện mà RDS ghi lại cho database kể lại toàn bộ câu chuyện của bài, từ lần đổi mật khẩu ở mục 7.4:

```bash
aws rds describe-events --source-type db-instance --source-identifier todo-db-tf --duration 10 --query "Events[].[Date,Message]" --output text
```

```
2026-12-13T05:52:29.264000+00:00	Reset master credentials
2026-12-13T05:55:54.276000+00:00	Finished updating DB parameter group
2026-12-13T05:57:15.710000+00:00	DB instance shutdown
2026-12-13T05:57:33.050000+00:00	DB instance restarted
```

`Reset master credentials` là lúc rotation áp mật khẩu mới. Từ `shutdown` tới `restarted` là 18 giây theo đồng hồ của RDS; app thấy lỗi ngắn hơn một chút vì PostgreSQL nhận kết nối trước khi RDS ghi sự kiện. Đây là thời gian ngừng của **Single-AZ**: chỉ có một máy, khi máy đó restart thì không có máy nào phục vụ. Áp bản vá trong maintenance window cũng gây ra khoảng ngừng tương tự. Bài 29 sẽ bật Multi-AZ và đo lại thời gian ngừng khi failover.

#### 8. Kiểm tra

Phần này gom các điều đã làm thành một danh sách kiểm tra có thể chạy lại bất cứ lúc nào.

##### 8.1. Đọc lại cấu hình

Trước khi chạy lệnh, đọc lại những gì đã cấu hình và tự hỏi vì sao:

| Thành phần | Cấu hình | Vì sao |
|---|---|---|
| Database | `db.t4g.micro`, Single-AZ, gp3 20 GiB, autoscaling tới 100 GiB | Rẻ nhất cho lab; Multi-AZ để Bài 29 |
| Vị trí | Subnet private, không IP public | Không có đường nào từ Internet tới database |
| SG của database | 5432 chỉ từ SG của máy app | Máy app thay đổi liên tục nhưng SG thì không |
| Mật khẩu | Do RDS quản lý trong Secrets Manager, tự đổi 7 ngày | Không ai chép mật khẩu; không nằm trong code hay state |
| Máy app | IAM role chỉ đọc được đúng một secret | Least privilege |
| Mã hoá | Ổ mã hoá bằng `aws/rds`, TLS bắt buộc | Cả dữ liệu lưu trữ lẫn dữ liệu trên đường truyền |
| Parameter group | `todo-pg18-tf`, log câu lệnh trên 500 ms | Tìm truy vấn chậm |
| Quản trị | EICE, SSH chuyển cổng qua máy app | Không cần bastion, không mở cổng ra Internet |

##### 8.2. Chạy script kiểm tra

Script `check-28.sh` hỏi AWS về database và gọi API qua CloudFront:

```bash
#!/bin/bash
# Kiểm tra Bài 28. Dùng: DOMAIN=example.com bash check-28.sh
D=${DOMAIN:?đặt DOMAIN}; ok=0; fail=0
check() { if [ "$2" = "$3" ]; then echo "PASS  $1 ($2)"; ok=$((ok+1)); else echo "FAIL  $1: được $2, cần $3"; fail=$((fail+1)); fi; }

DB=$(aws rds describe-db-instances --db-instance-identifier todo-db-tf --query "DBInstances[0].[DBInstanceStatus,PubliclyAccessible,StorageEncrypted,MultiAZ]" --output text | tr '\t' ' ')
check "1. todo-db-tf: status, public, encrypted, multi-AZ" "$DB" "available False True False"

SECRET=$(aws rds describe-db-instances --db-instance-identifier todo-db-tf --query "DBInstances[0].MasterUserSecret.SecretStatus" --output text)
check "2. mật khẩu master do Secrets Manager giữ" "$SECRET" "active"

STORAGE=$(curl -s https://todo.$D/api/info | python3 -c "import json,sys; print(json.load(sys.stdin)['storage'])")
check "3. app dùng PostgreSQL" "$STORAGE" "postgres"

T="check-28 $(date +%s)"
CODE=$(curl -s -o /dev/null -w "%{http_code}" -X POST https://todo.$D/api/todos -H "Content-Type: application/json" -d "{\"title\": \"$T\"}")
check "4. POST /api/todos" "$CODE" "201"

SEEN=0
for i in 1 2 3 4 5 6; do curl -s https://todo.$D/api/todos | grep -q "$T" && SEEN=$((SEEN+1)); done
check "5. cả 6 lần đọc đều thấy todo vừa tạo" "$SEEN" "6"

HOSTS=$(for i in $(seq 1 10); do curl -s https://todo.$D/api/info; echo; done | python3 -c "import json,sys; print(len({json.loads(l)['host'] for l in sys.stdin if l.strip()}))")
check "6. các request đi tới cả hai máy" "$HOSTS" "2"

PG=$(aws rds describe-db-instances --db-instance-identifier todo-db-tf --query "DBInstances[0].DBParameterGroups[0].[DBParameterGroupName,ParameterApplyStatus]" --output text | tr '\t' ' ')
check "7. parameter group riêng đã áp dụng" "$PG" "todo-pg18-tf in-sync"

echo "$ok PASS, $fail FAIL"
```

```
PASS  1. todo-db-tf: status, public, encrypted, multi-AZ (available False True False)
PASS  2. mật khẩu master do Secrets Manager giữ (active)
PASS  3. app dùng PostgreSQL (postgres)
PASS  4. POST /api/todos (201)
PASS  5. cả 6 lần đọc đều thấy todo vừa tạo (6)
PASS  6. các request đi tới cả hai máy (2)
PASS  7. parameter group riêng đã áp dụng (todo-pg18-tf in-sync)
7 PASS, 0 FAIL
```

Bảy mục đều PASS. Mục 5 là mục quan trọng nhất của bài: sáu lần đọc liên tiếp, rơi vào cả hai máy (mục 6), đều thấy todo vừa tạo.

#### Dọn tài nguyên

Database tạo trên console đã xong nhiệm vụ, nên tôi xoá nó ngay. `--skip-final-snapshot` bỏ bước chụp snapshot cuối, `--delete-automated-backups` xoá luôn các bản sao lưu tự động; với database thật, **đừng** dùng hai tuỳ chọn này, vì đó là cơ hội cuối để giữ dữ liệu.

```bash
aws rds delete-db-instance --db-instance-identifier todo-db-console --skip-final-snapshot --delete-automated-backups \
  --query "DBInstance.DBInstanceStatus"
```

```
"deleting"
```

Secret `rds!db-...` của database này do RDS quản lý nên bị xoá theo. Khi database đã xoá xong (lệnh `aws rds wait db-instance-deleted` chờ tới lúc đó), xoá Security Group và subnet group đã tạo cho nó:

```bash
aws rds wait db-instance-deleted --db-instance-identifier todo-db-console
aws ec2 delete-security-group --group-id $DB_SG
aws rds delete-db-subnet-group --db-subnet-group-name todo-db-private
```

Bài 29 dùng tiếp database `todo-db-tf`, cùng các stack `infra/asg`, `infra/web` và EC2 Instance Connect Endpoint. Nếu bạn làm tiếp ngay, **giữ nguyên** những thứ đó. Nếu dừng ở đây, cả lab tốn khoảng 2,5 USD mỗi ngày, nên hãy xoá theo thứ tự sau:

```bash
terraform -chdir=infra/web destroy
terraform -chdir=infra/db destroy
aws ec2 delete-instance-connect-endpoint --instance-connect-endpoint-id eice-0cc0cdc6b3bd86486
# chờ khoảng một phút cho endpoint xoá xong
aws ec2 delete-security-group --group-id $EICE_SG
terraform -chdir=infra/asg destroy
```

Thứ tự quan trọng vì các Security Group tham chiếu lẫn nhau, và AWS không cho xoá một SG khi rule của SG khác còn trỏ tới nó. SG của database và SG của endpoint đều có rule trỏ tới SG của máy app, nên phải xoá chúng trước stack `infra/asg`. `terraform destroy` của `infra/db` xoá database mà không chụp snapshot cuối (`skip_final_snapshot = true`), nên dữ liệu todo mất theo. Nếu sau này dựng lại `infra/asg` mà không có database, xoá hai dòng `db_host` và `db_secret_arn` trong `terraform.tfvars` để app quay về ghi file.

#### Tóm tắt

- **RDS** chạy database quan hệ có quản lý: AWS lo cài đặt, sao lưu, bản vá, theo dõi và thay máy; bạn không có SSH hay superuser thật, và chỉnh engine qua **parameter group**.
- Form tạo database có nhiều mặc định đắt: Multi-AZ DB cluster ba máy, `db.m7g.large`, 200 GiB, Enhanced Monitoring. Đọc kỹ từng mục.
- Database nằm trong **subnet private** (qua DB subnet group), không IP public, SG chỉ nhận 5432 từ **SG của máy app**.
- Kết nối bằng **endpoint** (tên DNS), không bằng IP.
- **Mã hoá ổ chỉ bật được lúc tạo**; dung lượng chỉ tăng, không giảm; bật **storage autoscaling** với mức trần.
- **Managed in AWS Secrets Manager**: RDS sinh mật khẩu, cất trong secret, tự đổi 7 ngày một lần. App đọc secret bằng IAM role và phải đọc lại khi mật khẩu bị từ chối.
- Máy trong subnet không có NAT cần **interface endpoint** để gọi Secrets Manager; `private_dns_enabled` giữ nguyên tên dịch vụ.
- Từ PostgreSQL 15, RDS bắt buộc TLS (`rds.force_ssl = 1`). Dùng `sslmode=verify-full` với bundle của RDS để kiểm tra cả danh tính của server.
- Master user có `rds_superuser`, không phải superuser. `max_connections` và `shared_buffers` là công thức theo bộ nhớ máy.
- Tham số **dynamic** có hiệu lực ngay; tham số **static** cần **reboot** (`pending-reboot`).
- **EC2 Instance Connect Endpoint** chỉ mở tunnel tới cổng 22 và 3389; muốn vào database, SSH tới một máy trong VPC rồi chuyển cổng.
- Single-AZ: reboot hay bản vá làm database ngừng vài chục giây. App nên trả lỗi rõ ràng và tự kết nối lại.

#### Góc ôn thi SAA

| Đề nói | Nghĩ ngay tới |
|---|---|
| "Giảm công quản trị database: bản vá, sao lưu, thay máy" | **RDS** (hoặc Aurora), không tự chạy trên EC2 |
| "Cần quyền root của hệ điều hành, cài agent riêng cho database" | **EC2** tự quản lý, hoặc **RDS Custom** (Oracle, SQL Server) |
| "Chỉ máy app được kết nối database, máy app do Auto Scaling tạo" | SG của database cho phép **SG của máy app** làm nguồn |
| "Mã hoá một RDS đang chạy không mã hoá" | Snapshot, **copy snapshot có bật mã hoá**, khôi phục database mới từ bản copy |
| "Không lưu mật khẩu database trong code, tự đổi mật khẩu định kỳ" | **Secrets Manager** (có rotation), app đọc bằng IAM role |
| "Đăng nhập database bằng IAM thay cho mật khẩu" | **IAM database authentication** (token 15 phút) |
| "Database sắp hết dung lượng, không muốn theo dõi bằng tay" | **Storage autoscaling** với maximum storage threshold |
| "Đổi tham số nhưng không có hiệu lực" | Tham số **static**: cần reboot; hoặc database còn dùng parameter group mặc định |
| "Cần IOPS cao và ổn định cho database lớn" | Storage **io2** (Provisioned IOPS) |
| "Mã hoá dữ liệu trên đường truyền tới RDS" | TLS (`rds.force_ssl`), client dùng CA bundle của RDS |
| "Máy trong subnet private không NAT cần gọi Secrets Manager" | **Interface VPC endpoint** cho Secrets Manager |
| "Quá nhiều kết nối tới database từ nhiều máy app hoặc Lambda" | **RDS Proxy** (Bài 29) |

#### Câu hỏi ôn tập

**Câu 1.** Một công ty có database RDS for PostgreSQL tạo từ hai năm trước, không bật mã hoá. Bộ phận an ninh yêu cầu dữ liệu phải được mã hoá khi lưu trữ. Cách nào đáp ứng yêu cầu?

- A. Sửa database, tích chọn **Enable encryption**, áp dụng trong maintenance window.
- B. Chụp snapshot, copy snapshot với tuỳ chọn mã hoá bằng KMS key, rồi khôi phục một database mới từ bản copy và chuyển app sang database mới.
- C. Bật `rds.force_ssl = 1` trong parameter group.
- D. Tạo read replica có bật mã hoá từ database hiện tại.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Mã hoá chỉ chọn được lúc tạo database (mục 3.9). Snapshot của database không mã hoá có thể được copy thành snapshot mã hoá, và database khôi phục từ đó sẽ được mã hoá. A không làm được: tuỳ chọn này không có khi sửa database. C là mã hoá trên đường truyền, không phải khi lưu trữ. D không được: read replica của database không mã hoá cũng không mã hoá.
</details>

**Câu 2.** Một API chạy trên các máy EC2 trong Auto Scaling Group cần mật khẩu của database RDS. Yêu cầu: không lưu mật khẩu trong code, user data hay biến môi trường, và mật khẩu được đổi tự động định kỳ. Cách nào phù hợp nhất?

- A. Lưu mật khẩu trong một file trên S3 có mã hoá SSE-S3, máy tải file lúc khởi động.
- B. Để RDS quản lý mật khẩu master trong Secrets Manager, gắn cho máy một IAM role có quyền `secretsmanager:GetSecretValue` trên đúng secret đó, app đọc secret lúc chạy.
- C. Lưu mật khẩu trong Systems Manager Parameter Store kiểu String, đọc bằng user data.
- D. Ghi mật khẩu vào launch template, chỉ cho admin xem launch template.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Secrets Manager tự đổi mật khẩu theo lịch, và máy đọc secret bằng credential tạm của IAM role, không có bí mật nào nằm trên máy hay trong cấu hình (mục 7). A không có cơ chế tự đổi mật khẩu. C: kiểu String không mã hoá, Parameter Store không tự đổi mật khẩu, và đọc trong user data rồi ghi ra file trái yêu cầu. D để lộ mật khẩu trong user data.
</details>

**Câu 3.** Một database RDS nằm trong subnet private. Các máy app được Auto Scaling Group tạo ra trong hai subnet private khác, IP thay đổi mỗi lần scale. Cách nào chỉ cho phép các máy app kết nối tới database, với ít công bảo trì nhất?

- A. Security Group của database cho phép cổng 5432 từ CIDR của toàn VPC.
- B. Security Group của database cho phép cổng 5432 từ Security Group của các máy app.
- C. Network ACL của subnet database cho phép cổng 5432 từ IP của từng máy app, cập nhật bằng Lambda mỗi lần scale.
- D. Bật **Public access** cho database và giới hạn bằng mật khẩu mạnh.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Rule tham chiếu SG áp dụng cho mọi máy mang SG đó, bất kể IP (mục 2.2). A cho phép mọi thứ trong VPC, rộng hơn cần thiết. C chạy được nhưng phức tạp và dễ sai. D đưa database ra Internet.
</details>

**Câu 4.** Một kỹ sư tạo parameter group riêng cho RDS for PostgreSQL, đổi `shared_buffers`, và gắn parameter group vào database. Một ngày sau, `SHOW shared_buffers` vẫn trả giá trị cũ. Trạng thái parameter group trên database là `pending-reboot`. Vì sao?

- A. Parameter group riêng chỉ có hiệu lực sau maintenance window kế tiếp.
- B. `shared_buffers` là tham số static, chỉ có hiệu lực sau khi database reboot.
- C. RDS không cho đổi `shared_buffers`.
- D. Cần tạo lại database để áp parameter group mới.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Tham số static (cột `ApplyType` là `static`) chỉ có hiệu lực sau reboot; trạng thái `pending-reboot` nói đúng điều đó (mục 6.2). Gắn một parameter group khác vào database cũng cần reboot. A sai: maintenance window không tự reboot để áp tham số. C sai: `shared_buffers` sửa được. D không cần thiết.
</details>

**Câu 5.** Một công ty cần chạy Oracle Database với một agent giám sát của bên thứ ba, agent này phải được cài vào hệ điều hành của máy chủ database. Công ty vẫn muốn AWS lo phần sao lưu tự động. Nên dùng gì?

- A. Amazon RDS for Oracle.
- B. Amazon RDS Custom for Oracle.
- C. Amazon Aurora.
- D. Oracle trên EC2, sao lưu bằng AWS Backup.

<details markdown="1">
<summary>Đáp án</summary>

**B.** RDS Custom cho quyền truy cập hệ điều hành và cài phần mềm riêng, trong khi vẫn có sao lưu tự động của RDS; nó chỉ có cho Oracle và SQL Server. A không cho truy cập hệ điều hành (mục 1). C không chạy Oracle. D chạy được nhưng công ty phải tự quản lý mọi thứ, nhiều công hơn B.
</details>

Database hiện chỉ có một máy, nên mỗi lần reboot hay áp bản vá, API ngừng vài chục giây như mục 7.5 đã thấy. Bài 29 sẽ làm database bền hơn: bật **Multi-AZ** và đo thời gian failover, tạo **read replica** để chia tải đọc, khôi phục dữ liệu về **một thời điểm bất kỳ** từ bản sao lưu, và đặt **RDS Proxy** trước database để gom kết nối.
