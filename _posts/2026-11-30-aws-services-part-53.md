---
layout: post
title:  "382. AWS cho backend developer (Bài 53: Ôn SAA-C03 phần 1: từ khoá trong đề dẫn tới dịch vụ nào, và các cặp dịch vụ dễ nhầm)."
date:   2026-11-30 16:40:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, SAA-C03, Certification, Exam]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 53
---
Năm mươi hai bài trước đi theo thứ tự một backend developer cần: mạng, máy chủ, database, serverless, vận hành. Đề SAA-C03 thì không đi theo thứ tự nào: mỗi câu là một tình huống ngắn, bốn đáp án đều là dịch vụ có thật và đều "chạy được", chỉ một đáp án hợp nhất với **ràng buộc** mà đề đặt ra. Bài này gom lại những gì đã học thành hai công cụ cho việc làm đề: **bản đồ từ khoá**, đọc thấy cụm từ nào thì nghĩ ngay tới dịch vụ nào, và **bảng các cặp dễ nhầm**, những dịch vụ trông giống nhau mà đề hay đặt cạnh nhau để thử bạn.

> **Trong bài này**
> - **Bạn sẽ làm được:** đọc một câu hỏi và tìm ra ràng buộc quyết định; nối cụm từ trong đề với dịch vụ; phân biệt khoảng ba chục cặp dịch vụ hay bị đặt cạnh nhau; nhớ những con số giới hạn hay được hỏi.
> - **Thời gian:** khoảng 60 phút đọc; nên quay lại bài này vài lần trước ngày thi.
> - **Chi phí:** không. Bài không có lab.
> - **Cần có:** đã đọc các bài trước; mỗi dòng trong bảng có ghi bài giải thích chi tiết.
> - **Đề thi SAA-C03:** thông tin chung về đề (65 câu, 130 phút, điểm đạt 720, bốn domain) ở mục 7 của Bài 1.

#### 1. Đọc đề: tìm ràng buộc trước, tìm dịch vụ sau

Phần lớn câu hỏi có cấu trúc: một đoạn mô tả hệ thống, một yêu cầu, và một cụm từ cuối câu quyết định đáp án. Bốn đáp án thường đều giải quyết được yêu cầu, nhưng chỉ một đáp án thoả cụm từ cuối câu. Vì vậy hãy đọc câu cuối trước, gạch chân ràng buộc, rồi mới đọc mô tả:

| Cụm từ trong đề | Nghĩa là | Thường loại đáp án nào |
|---|---|---|
| *least operational overhead*, *fully managed*, *minimal management* | Ít việc vận hành nhất: ưu tiên serverless và dịch vụ managed | Tự cài trên EC2, tự viết script, tự quản lý cluster |
| *most cost-effective*, *lowest cost* | Rẻ nhất mà vẫn đạt yêu cầu | Dịch vụ cao cấp thừa so với yêu cầu: Multi-AZ khi không cần, Provisioned IOPS khi gp3 đủ, Enterprise Support |
| *highly available*, *fault tolerant* | Chịu được mất một AZ (hoặc một máy) | Mọi thứ nằm trong một AZ, một instance |
| *minimal changes to the application*, *without modifying code* | Giữ nguyên code | Đáp án bắt viết lại sang Lambda, đổi database engine |
| *as quickly as possible*, *near real-time* | Độ trễ thấp | Batch hằng đêm, chép file theo lịch |
| *most secure*, *least privilege* | Quyền hẹp nhất, dữ liệu không ra Internet | Access key dài hạn, bucket public, traffic qua Internet thay vì endpoint |
| *decouple* | Tách hai thành phần để chúng không chờ nhau | Gọi đồng bộ trực tiếp |

Hai mẹo nữa: đáp án nhắc tới một dịch vụ **không tồn tại hoặc không làm được việc đó** (ví dụ "bật Multi-AZ cho DynamoDB", "dùng SCP để cấp quyền") thì loại ngay; khi hai đáp án đều đúng về kỹ thuật, đáp án nào làm nhiều việc thủ công hơn thường là đáp án sai.

#### 2. Bản đồ từ khoá theo nhóm dịch vụ

Mỗi bảng dưới đây đi từ cụm từ hay gặp trong đề tới dịch vụ, kèm bài trong series có giải thích; dấu — là dịch vụ series chưa có bài riêng, chỉ cần nhớ nó dùng cho việc gì. Đây không phải danh sách đầy đủ mọi dịch vụ AWS, mà là những gì đề SAA-C03 hỏi nhiều.

##### 2.1. Danh tính, quyền và bảo mật

| Đề nói | Nghĩ ngay tới | Bài |
|---|---|---|
| Đăng nhập một lần cho nhiều tài khoản AWS, dùng danh tính của công ty | IAM Identity Center (kết nối Active Directory hoặc IdP SAML) | 2, 5 |
| App trên EC2, Lambda, ECS cần gọi API AWS | IAM role (instance profile, execution role, task role), không dùng access key | 6, 13, 39, 41 |
| Cho tài khoản khác truy cập tài nguyên | Role chéo tài khoản, hoặc resource policy (bucket policy, KMS key policy) | 6, 7 |
| Giới hạn quyền tối đa của một user hay role | Permission boundary | 50 |
| Giới hạn quyền cho cả tài khoản, kể cả root của tài khoản đó | SCP của Organizations | 50 |
| Người dùng cuối đăng ký, đăng nhập vào app web, mobile | Cognito user pool | 36 |
| Người dùng của app (kể cả khách) cần credential AWS tạm thời để gọi thẳng S3, DynamoDB | Cognito identity pool | 36 |
| Mã hoá với key do mình quản lý, xoay vòng, có log ai dùng key | KMS customer managed key | 35 |
| Key phải nằm trong HSM dành riêng (single-tenant), chỉ khách hàng giữ key | CloudHSM | 35 |
| Mật khẩu database tự xoay vòng | Secrets Manager | 34 |
| Cấu hình và chuỗi bí mật đơn giản, rẻ | Parameter Store (SecureString) | 34 |
| Chứng chỉ TLS miễn phí, tự gia hạn cho ALB, CloudFront | ACM | 22 |
| Chặn SQL injection, XSS, giới hạn request theo IP | WAF | 37 |
| Chống DDoS tầng 3, 4 (miễn phí) / có đội hỗ trợ và bồi hoàn chi phí | Shield Standard / Shield Advanced | 37 |
| Phát hiện hành vi bất thường từ CloudTrail, VPC Flow Logs, DNS | GuardDuty | 37 |
| Quét lỗ hổng EC2, image ECR, Lambda | Inspector | 37, 38 |
| Tìm dữ liệu nhạy cảm (số thẻ, thông tin cá nhân) trong S3 | Macie | 37 |
| Gom kết quả của mọi dịch vụ bảo mật, chấm điểm theo chuẩn | Security Hub | 37 |
| Ai đã gọi API nào, lúc nào | CloudTrail | 37 |
| Cấu hình tài nguyên thay đổi ra sao, có tuân thủ quy tắc không | AWS Config | 37 |

##### 2.2. Mạng và phân phối nội dung

| Đề nói | Nghĩ ngay tới | Bài |
|---|---|---|
| Instance trong private subnet cần ra Internet (cập nhật gói), không cho Internet vào | NAT Gateway (đặt ở public subnet, mỗi AZ một cái để HA) | 9 |
| IPv6 ra Internet một chiều | Egress-only Internet Gateway | 9 |
| Truy cập S3, DynamoDB từ VPC không qua Internet, không tốn phí | Gateway endpoint | 9 |
| Truy cập dịch vụ AWS khác (SQS, Secrets Manager, ECR...) riêng tư | Interface endpoint (PrivateLink) | 9 |
| Cung cấp dịch vụ của mình cho VPC khác mà không mở cả mạng | PrivateLink (NLB + endpoint service) | 11 |
| Nối vài VPC với nhau | VPC peering (không bắc cầu) | 11 |
| Nối hàng chục VPC và on-premises theo mô hình hub | Transit Gateway | 11 |
| Kết nối riêng, băng thông ổn định từ data center | Direct Connect (dự phòng bằng Site-to-Site VPN) | 11 |
| Kết nối mã hoá qua Internet, dựng trong vài phút | Site-to-Site VPN | 11 |
| Chặn một IP cụ thể ở mức subnet | Network ACL (có rule deny) | 10 |
| Firewall stateful cho instance | Security group (chỉ allow) | 10 |
| Ghi lại traffic IP vào và ra | VPC Flow Logs | 11 |
| Cache nội dung tĩnh và động gần người dùng, HTTPS, chặn truy cập thẳng S3 | CloudFront + OAC | 26, 27 |
| IP tĩnh toàn cầu, tăng tốc TCP/UDP, chuyển vùng nhanh | Global Accelerator | 26 |
| Định tuyến DNS theo độ trễ / vị trí người dùng / tỉ lệ / sức khoẻ | Route 53 latency / geolocation / weighted / failover | 21 |

##### 2.3. Compute và container

| Đề nói | Nghĩ ngay tới | Bài |
|---|---|---|
| Tải ổn định, chạy 1–3 năm | Savings Plans hoặc Reserved Instances | 15 |
| Việc chịu được ngắt quãng (batch, xử lý ảnh, CI) | Spot Instances | 15 |
| Phần mềm license theo máy vật lý, yêu cầu tuân thủ phần cứng riêng | Dedicated Hosts | 15 |
| Độ trễ mạng thấp nhất giữa các instance (HPC) | Cluster placement group | 15 |
| Tự thêm, bớt máy theo tải | Auto Scaling group + target tracking | 18, 19 |
| Biết trước giờ cao điểm hằng ngày | Scheduled scaling (hoặc predictive scaling) | 19 |
| Cân bằng tải HTTP, định tuyến theo path, host | ALB | 16, 17 |
| TCP/UDP, hàng triệu request mỗi giây, IP tĩnh | NLB | 17 |
| Chèn firewall, IDS bên thứ ba vào đường traffic | Gateway Load Balancer | 17 |
| Code chạy theo sự kiện, dưới 15 phút, không quản lý server | Lambda | 41 |
| Container không quản lý máy | ECS hoặc EKS trên Fargate | 39 |
| Đã dùng Kubernetes, muốn giữ công cụ | EKS | 39 |
| Đưa code lên, AWS lo hạ tầng web app | Elastic Beanstalk | 40 |
| Job batch lớn, hàng đợi, tự chọn instance | AWS Batch | — |

##### 2.4. Lưu trữ

| Đề nói | Nghĩ ngay tới | Bài |
|---|---|---|
| Object truy cập không đoán trước được | S3 Intelligent-Tiering | 23 |
| Truy cập ít nhưng khi cần phải lấy ngay | S3 Standard-IA (hoặc Glacier Instant Retrieval nếu vài tháng mới đọc một lần) | 23 |
| Dữ liệu tạo lại được, truy cập ít, rẻ | S3 One Zone-IA | 23 |
| Lưu trữ lâu dài, lấy trong vài giờ / tới 12–48 giờ | Glacier Flexible Retrieval / Glacier Deep Archive | 23 |
| Tự chuyển lớp, tự xoá theo tuổi object | S3 Lifecycle | 25 |
| Chống xoá, ghi đè (WORM) | S3 Object Lock (cần versioning) | 25 |
| Upload file lớn nhanh, ổn định | Multipart upload; Transfer Acceleration nếu người dùng ở xa | 25 |
| Cho người dùng upload, download tạm thời không cần credential | Presigned URL | 24 |
| Ổ đĩa cho một instance, giữ dữ liệu khi stop | EBS (gp3 mặc định; io2 cho IOPS cao) | 14 |
| Ổ tạm cực nhanh, mất khi stop | Instance store | 14 |
| File system dùng chung cho nhiều instance Linux, tự lớn | EFS | 14 |
| File share Windows (SMB, Active Directory) | FSx for Windows File Server | 14 |
| HPC, xử lý dữ liệu S3 tốc độ cao | FSx for Lustre | 14 |
| NFS, SMB, iSCSI đa giao thức, snapshot kiểu NetApp | FSx for NetApp ONTAP | — |

##### 2.5. Database

| Đề nói | Nghĩ ngay tới | Bài |
|---|---|---|
| Database quan hệ managed, chịu mất một AZ | RDS Multi-AZ | 28, 29 |
| Giảm tải đọc cho database quan hệ | Read replica (hoặc ElastiCache) | 29, 31 |
| Hiệu năng cao, tự tăng storage, 15 replica, failover nhanh | Aurora | 30 |
| Tải không đều, có lúc không dùng | Aurora Serverless v2 | 30 |
| Database quan hệ đọc ghi toàn cầu, RPO khoảng 1 giây | Aurora Global Database | 30 |
| Lambda mở quá nhiều kết nối tới RDS | RDS Proxy | 42 |
| Key-value, độ trễ mili giây ở mọi quy mô, serverless | DynamoDB | 32 |
| DynamoDB cần độ trễ micro giây khi đọc | DAX | 33 |
| Bảng ghi được ở nhiều Region | DynamoDB Global Tables | 33 |
| Cache, session, bảng xếp hạng | ElastiCache (Valkey, Redis OSS) | 31 |
| Kho dữ liệu, truy vấn phân tích trên hàng TB | Redshift | 46 |
| Quan hệ phức tạp (mạng xã hội, gợi ý) | Neptune (graph) | — |
| Tương thích MongoDB | DocumentDB | — |
| Dữ liệu chuỗi thời gian (IoT, metric) | Timestream | — |

##### 2.6. Tích hợp, sự kiện và dữ liệu

| Đề nói | Nghĩ ngay tới | Bài |
|---|---|---|
| Tách producer và consumer, consumer xử lý theo tốc độ của mình | SQS | 44 |
| Giữ đúng thứ tự, không trùng lặp | SQS FIFO | 44 |
| Message xử lý lỗi nhiều lần phải để riêng ra | Dead-letter queue | 44 |
| Một sự kiện gửi tới nhiều nơi cùng lúc | SNS (fan-out sang nhiều hàng đợi SQS) | 45 |
| Định tuyến sự kiện theo nội dung, từ dịch vụ AWS và SaaS, lịch chạy | EventBridge (rule, Scheduler) | 45 |
| Quy trình nhiều bước, có nhánh, thử lại, chờ người duyệt | Step Functions | 46 |
| Dòng dữ liệu thời gian thực, nhiều consumer đọc lại được, giữ thứ tự theo shard | Kinesis Data Streams | 46 |
| Đổ dữ liệu streaming vào S3, Redshift, OpenSearch, không viết consumer | Amazon Data Firehose | 46 |
| Ứng dụng cũ dùng JMS, AMQP, MQTT, muốn chuyển lên mà không sửa code | Amazon MQ | 42 |
| Gửi email từ app | SES | 44 |
| SQL trực tiếp trên file trong S3, trả tiền theo lượng dữ liệu quét | Athena | 46 |
| Crawl dữ liệu, tạo catalog, ETL serverless | Glue | 46 |
| Hadoop, Spark trên cluster managed | EMR | 46 |
| Tìm kiếm toàn văn, phân tích log | OpenSearch Service | 46 |
| Dashboard BI | QuickSight | 46 |

##### 2.7. Vận hành, triển khai và chi phí

| Đề nói | Nghĩ ngay tới | Bài |
|---|---|---|
| Metric, log, cảnh báo khi vượt ngưỡng | CloudWatch (metric, Logs, alarm) | 47 |
| Metric bộ nhớ, ổ đĩa của EC2 | CloudWatch agent (EC2 không tự gửi metric bộ nhớ) | 47 |
| Truy vết một request qua nhiều dịch vụ | X-Ray | 47 |
| Chạy lệnh, vá hệ điều hành cho hàng trăm máy, vào máy không cần SSH | Systems Manager (Run Command, Patch Manager, Session Manager) | 13 |
| Hạ tầng dưới dạng code, dựng lại giống hệt ở Region khác | CloudFormation (StackSets cho nhiều tài khoản), Terraform | 48 |
| Deploy tự động khi push code | CodePipeline, CodeBuild, CodeDeploy (hoặc GitHub Actions + OIDC) | 49 |
| Đặt ngưỡng chi phí, nhận cảnh báo | Budgets | 2, 50 |
| Xem chi phí theo dịch vụ, tag, dự báo | Cost Explorer, cost allocation tag | 50 |
| Đề xuất cỡ instance phù hợp | Compute Optimizer | 50 |
| Nhiều tài khoản, hoá đơn chung, chia sẻ giảm giá | Organizations consolidated billing | 50 |
| Backup tập trung, copy sang Region khác, chống xoá | AWS Backup, Vault Lock | 51 |

#### 3. Các cặp dịch vụ dễ nhầm

Phần khó nhất của đề không phải là nhớ tên dịch vụ, mà là phân biệt hai dịch vụ cùng làm một việc nhưng khác nhau ở một điểm. Mỗi dòng dưới đây nêu đúng điểm khác đó.

##### 3.1. Mạng

| Cặp | Khác nhau ở đâu | Chọn bên trái khi |
|---|---|---|
| Security group / Network ACL | SG gắn vào ENI, stateful (traffic trả về tự được phép), chỉ có allow. NACL gắn vào subnet, stateless (phải mở cả chiều về, kể cả cổng tạm), có allow và deny, xét theo số thứ tự | Kiểm soát theo từng instance; NACL khi cần **chặn** một dải IP |
| Gateway endpoint / Interface endpoint | Gateway: chỉ S3 và DynamoDB, là route trong route table, miễn phí. Interface: hầu hết dịch vụ, là ENI có IP riêng, tính tiền theo giờ và GB, dùng được từ on-premises qua VPN/Direct Connect | Chỉ cần S3, DynamoDB từ trong VPC |
| NAT Gateway / Internet Gateway | IGW: hai chiều, cho tài nguyên có IP public. NAT: chỉ chiều ra, cho private subnet; nằm trong một AZ | Tài nguyên phải nhận kết nối từ Internet (dùng IGW); chỉ cần đi ra thì NAT |
| VPC peering / Transit Gateway | Peering: một-một, không bắc cầu, không tốn phí theo giờ. TGW: hub cho hàng nghìn VPC và VPN/Direct Connect, có route table riêng, tính phí theo giờ và GB | Ít VPC, không cần định tuyến bắc cầu |
| Site-to-Site VPN / Direct Connect | VPN: qua Internet, mã hoá IPsec, dựng trong vài phút, băng thông không ổn định. DX: đường riêng, ổn định, mất hàng tuần để có, không tự mã hoá | Cần ngay, chi phí thấp, hoặc làm đường dự phòng cho DX |
| CloudFront / Global Accelerator | CloudFront: cache nội dung HTTP(S) ở edge. GA: không cache, đưa traffic TCP/UDP vào mạng AWS sớm nhất, cho hai IP anycast cố định | Nội dung web cache được; GA khi cần IP tĩnh, giao thức không phải HTTP, failover giữa Region nhanh |
| ALB / NLB | ALB: tầng 7, định tuyến theo path, host, header, tích hợp Cognito, WAF. NLB: tầng 4, độ trễ rất thấp, IP tĩnh mỗi AZ, giữ IP nguồn | HTTP với định tuyến theo nội dung |
| Route 53 latency / geolocation | Latency: trả Region có độ trễ thấp nhất với người dùng. Geolocation: theo quốc gia, châu lục của người dùng (bản quyền nội dung, ngôn ngữ, luật) | Mục tiêu là tốc độ |
| Route 53 alias / CNAME | Alias trỏ tới tài nguyên AWS, dùng được ở apex (`example.com`), không tính phí truy vấn. CNAME không dùng được ở apex | Trỏ tới ALB, CloudFront, S3 website |

##### 3.2. Compute và lưu trữ

| Cặp | Khác nhau ở đâu | Chọn bên trái khi |
|---|---|---|
| Savings Plans / Reserved Instances | Compute Savings Plans cam kết USD mỗi giờ, áp cho mọi họ instance, Region, cả Fargate và Lambda. RI gắn với loại instance (Standard) hoặc đổi được trong một họ (Convertible); cũng có RI cho RDS, ElastiCache, Redshift | Muốn linh hoạt đổi loại máy, Region, sang container |
| Spot / On-Demand | Spot rẻ tới 90% nhưng bị thu hồi với thông báo 2 phút | Việc chịu được ngắt quãng |
| Lambda / Fargate | Lambda: tối đa 15 phút, trả theo mili giây, tự scale về 0. Fargate: container chạy bao lâu cũng được, trả theo vCPU và GB mỗi giây | Việc ngắn, theo sự kiện, tải thất thường |
| EBS / EFS | EBS: gắn một instance (trừ io2 Multi-Attach), trong một AZ. EFS: NFS dùng chung cho hàng nghìn client ở nhiều AZ, tự lớn, đắt hơn mỗi GB | Một máy cần ổ đĩa nhanh |
| EFS / FSx for Windows | EFS: NFS, Linux. FSx for Windows: SMB, Windows, Active Directory | Client Linux |
| S3 Standard-IA / One Zone-IA | One Zone-IA chỉ lưu trong một AZ, rẻ hơn khoảng 20%, mất khi AZ hỏng | Dữ liệu không tạo lại được |
| Glacier Instant / Flexible / Deep Archive | Instant: đọc ngay (mili giây). Flexible: vài phút tới 12 giờ. Deep Archive: 12–48 giờ, rẻ nhất | Instant khi hiếm đọc nhưng cần ngay |
| S3 versioning / Object Lock | Versioning giữ bản cũ nhưng người có quyền vẫn xoá được version. Object Lock (compliance mode) không ai xoá được tới hạn | Chỉ cần lấy lại bản cũ khi ghi đè nhầm |
| S3 CRR / SRR | Cross-Region cho DR, giảm độ trễ ở Region khác. Same-Region để gom log, tách tài khoản production và test | Cần bản sao ở Region khác |

##### 3.3. Database

| Cặp | Khác nhau ở đâu | Chọn bên trái khi |
|---|---|---|
| RDS Multi-AZ / read replica | Multi-AZ: standby đồng bộ để failover, không đọc được (dạng một standby). Read replica: bất đồng bộ, đọc được, có thể ở Region khác, promote thủ công | Mục tiêu là sẵn sàng cao |
| Aurora replica / Aurora Global Database | Replica: trong một Region, chung storage, độ trễ vài chục mili giây. Global: Region khác, RPO khoảng 1 giây, chuyển vai dưới 1 phút | Sẵn sàng trong một Region, giảm tải đọc |
| ElastiCache / DAX | ElastiCache: cache tổng quát, app tự viết logic cache. DAX: chỉ cho DynamoDB, cùng API, gần như không sửa code | Cache kết quả database quan hệ, session, tính toán |
| DynamoDB on-demand / provisioned | On-demand: trả theo request, không lo capacity. Provisioned: đặt RCU/WCU, rẻ hơn khi tải ổn định, có auto scaling | Tải không đoán trước được, bảng mới |
| DynamoDB PITR / on-demand backup | PITR: về bất kỳ giây nào trong 35 ngày gần nhất. On-demand: bản chụp giữ tới khi xoá | Sửa lỗi người, RPO vài giây |
| RDS / Aurora Serverless v2 | RDS: chọn cỡ instance cố định. Serverless v2: tự tăng giảm theo ACU | Tải ổn định, cần kiểm soát chi phí cố định |
| Redshift / Athena | Redshift: kho dữ liệu, cluster hoặc serverless, truy vấn phức tạp lặp lại thường xuyên. Athena: không có hạ tầng, truy vấn thẳng file trên S3 | Truy vấn nặng, thường xuyên, nhiều người dùng |

##### 3.4. Tích hợp

| Cặp | Khác nhau ở đâu | Chọn bên trái khi |
|---|---|---|
| SQS / SNS | SQS: pull, message nằm chờ tới khi consumer xử lý xong và xoá. SNS: push tới mọi subscriber ngay, không lưu lại | Một consumer xử lý theo tốc độ của mình |
| SNS / EventBridge | SNS: fan-out đơn giản, lượng lớn, có SMS, email. EventBridge: lọc theo nội dung phong phú, sự kiện từ dịch vụ AWS và SaaS, schema, replay, lịch | Fan-out đơn giản, throughput rất lớn |
| SQS / Kinesis Data Streams | SQS: mỗi message một consumer xử lý rồi xoá. Kinesis: nhiều consumer đọc cùng dữ liệu, đọc lại được trong thời gian giữ, thứ tự theo shard | Hàng đợi công việc |
| Kinesis Data Streams / Data Firehose | Streams: tự viết consumer, độ trễ dưới giây. Firehose: không cần code, gom theo buffer rồi ghi vào S3, Redshift, OpenSearch | Cần xử lý tuỳ biến, thời gian thực |
| Step Functions Standard / Express | Standard: chạy tới 1 năm, exactly-once, lịch sử đầy đủ. Express: tới 5 phút, lượng lớn, at-least-once, rẻ | Quy trình dài, cần audit |
| SQS standard / FIFO | Standard: throughput gần như không giới hạn, có thể trùng và lệch thứ tự. FIFO: đúng thứ tự trong nhóm, không trùng, throughput giới hạn hơn | Không cần thứ tự tuyệt đối |

##### 3.5. Bảo mật và quản trị

| Cặp | Khác nhau ở đâu | Chọn bên trái khi |
|---|---|---|
| CloudTrail / CloudWatch / Config | CloudTrail: ai gọi API gì. CloudWatch: hiệu năng, log, cảnh báo. Config: cấu hình tài nguyên theo thời gian và tuân thủ | Điều tra ai đã làm gì |
| Secrets Manager / Parameter Store | Secrets Manager: xoay vòng tự động, replica sang Region khác, tính tiền mỗi secret. Parameter Store: rẻ (standard miễn phí), không tự xoay vòng | Mật khẩu database cần xoay vòng |
| KMS / CloudHSM | KMS: managed, tích hợp mọi dịch vụ AWS. CloudHSM: HSM riêng, bạn quản lý user và key, AWS không truy cập được | Hầu hết trường hợp |
| SSE-S3 / SSE-KMS / SSE-C | SSE-S3: AWS quản lý key, mặc định. SSE-KMS: key trong KMS, có log CloudTrail, kiểm soát bằng key policy. SSE-C: bạn gửi key mỗi request | Không cần kiểm soát key riêng |
| GuardDuty / Inspector / Macie | GuardDuty: phát hiện mối đe doạ từ log. Inspector: quét lỗ hổng phần mềm. Macie: tìm dữ liệu nhạy cảm trong S3 | Phát hiện tài khoản bị xâm nhập, máy đào coin |
| WAF / Shield | WAF: luật tầng 7 (SQL injection, rate limit). Shield: chống DDoS tầng 3, 4; Advanced thêm tầng 7 và đội hỗ trợ | Lọc request theo nội dung |
| SCP / IAM policy / permission boundary | SCP: trần cho cả tài khoản. Boundary: trần cho một user, role. IAM policy: cấp quyền. Quyền hiệu lực là giao của cả ba | Áp giới hạn cho mọi principal trong nhiều tài khoản |
| Cognito user pool / identity pool | User pool: danh bạ người dùng, đăng nhập, trả JWT. Identity pool: đổi danh tính (kể cả khách) lấy credential AWS tạm thời | App cần đăng nhập và API kiểm JWT |

#### 4. Những con số hay được hỏi

Đề không hỏi nhiều số, nhưng vài con số là chìa khoá để loại đáp án: một việc chạy 20 phút thì không thể là Lambda, một item 1 MB không thể nằm trong một item DynamoDB.

| Dịch vụ | Con số | Bài |
|---|---|---|
| Lambda | Chạy tối đa 15 phút; memory tới 10 GB (CPU tăng theo memory) | 41 |
| SQS | Message tối đa 1 MiB; giữ message mặc định 4 ngày, tối đa 14 ngày; visibility timeout tối đa 12 giờ; long polling tối đa 20 giây | 44 |
| DynamoDB | Item tối đa 400 KB; PITR về bất kỳ giây nào trong 35 ngày | 32, 33 |
| S3 | Object tối đa 5 TB; một lần PUT tối đa 5 GB, lớn hơn phải dùng multipart | 23, 25 |
| EBS gp3 | 3.000 IOPS và 125 MiB/s có sẵn ở mọi dung lượng, mua thêm được | 14 |
| Aurora | Sáu bản sao dữ liệu trên ba AZ; tối đa 15 replica | 30 |
| RDS | Automated backup giữ tối đa 35 ngày | 29 |
| Kinesis Data Streams | Giữ dữ liệu từ 24 giờ tới 365 ngày | 46 |
| Spot | Thông báo trước 2 phút khi bị thu hồi | 15 |
| Step Functions | Standard tới 1 năm, Express tới 5 phút | 46 |
| CloudTrail | Event history xem được 90 ngày; giữ lâu hơn thì tạo trail ghi vào S3 | 37 |
| SCP | Mỗi policy tối đa 5.120 ký tự; tối đa 5 SCP gắn vào mỗi root, OU, tài khoản | 50 |

#### 5. Kiểm tra

Bài này không có script kiểm tra; thay vào đó, tự kiểm tra theo ba mức:

**Mức 1.** Che cột "Nghĩ ngay tới" của các bảng ở mục 2, đọc cột "Đề nói" và tự trả lời. Đánh dấu những dòng trả lời sai hoặc chậm, đọc lại bài được ghi ở cột cuối.

**Mức 2.** Với mỗi cặp ở mục 3, tự viết một câu hỏi tình huống mà đáp án là bên phải của cặp. Viết được câu hỏi cho thấy bạn đã hiểu điểm khác nhau.

**Mức 3.** Không nhìn bài, vẽ lại kiến trúc todo app của series (CloudFront, S3, ALB, ECS hoặc Lambda, DynamoDB, Cognito) và trả lời: mỗi thành phần chịu được mất một AZ không, và nếu cả Region Singapore sập thì cần những gì ở Region khác. Bài 52 có câu trả lời.

#### 6. Dọn tài nguyên

Bài không tạo tài nguyên nào.

#### Tóm tắt

- Đọc câu cuối của đề trước để tìm ràng buộc quyết định (ít vận hành nhất, rẻ nhất, sẵn sàng cao, không sửa code, an toàn nhất), rồi mới chọn dịch vụ.
- Bốn đáp án thường đều chạy được; đáp án đúng là đáp án thoả ràng buộc với ít việc thủ công nhất.
- Mỗi nhóm dịch vụ có vài cụm từ đặc trưng dẫn thẳng tới đáp án: "decouple" là SQS, "fan-out" là SNS, "WORM" là Object Lock hoặc Vault Lock, "không qua Internet tới S3" là gateway endpoint, "IP tĩnh toàn cầu" là Global Accelerator.
- Phần lớn câu khó là chọn giữa hai dịch vụ gần giống nhau; nhớ đúng một điểm khác biệt của mỗi cặp là đủ để loại đáp án.
- Vài con số (15 phút của Lambda, 400 KB của DynamoDB, 1 MiB của SQS, 35 ngày của PITR) giúp loại nhanh những đáp án không làm được.

#### Góc ôn thi SAA

| Đề nói | Nghĩ ngay tới |
|---|---|
| *least operational overhead* | Dịch vụ serverless hoặc managed, không tự cài trên EC2 |
| *most cost-effective* | Đáp án đạt yêu cầu với dịch vụ rẻ nhất, không thừa |
| *decouple* | SQS (hoặc SNS, EventBridge khi có nhiều bên nhận) |
| *without changing the application code* | Giữ engine, giữ giao thức: RDS cùng engine, Amazon MQ, Storage Gateway, MGN |
| *real-time*, *streaming*, *nhiều consumer* | Kinesis Data Streams |
| *đổ thẳng vào S3, không viết code* | Data Firehose |
| *cùng một API DynamoDB, nhanh hơn* | DAX |
| *ai đã xoá tài nguyên* | CloudTrail |
| *tài nguyên có tuân thủ quy định không* | AWS Config |

#### Câu hỏi ôn tập

**1.** Một app trên EC2 ghi file log vào ổ đĩa và cần chia sẻ chúng giữa 10 instance Linux ở hai AZ. Yêu cầu ít vận hành nhất. Chọn gì?

<details markdown="1"><summary>Đáp án</summary>
EFS: file system NFS dùng chung cho nhiều instance ở nhiều AZ, tự tăng dung lượng, không cần quản lý server. EBS chỉ gắn vào một instance trong một AZ (Multi-Attach của io2 giới hạn trong một AZ và cần file system hỗ trợ cluster); S3 không phải file system; FSx for Windows dùng SMB cho Windows.
</details>

**2.** Đơn hàng từ website phải được xử lý đúng thứ tự cho từng khách hàng, không xử lý trùng. Lượng đơn vài chục mỗi giây. Chọn gì?

<details markdown="1"><summary>Đáp án</summary>
SQS FIFO với message group ID là mã khách hàng: thứ tự được giữ trong mỗi nhóm, các nhóm khác nhau vẫn xử lý song song; deduplication loại message trùng. SQS standard có thể trùng và lệch thứ tự; SNS không lưu message để xử lý theo tốc độ của consumer.
</details>

**3.** Instance trong private subnet cần đọc ghi S3 với lượng lớn dữ liệu. Hiện traffic đi qua NAT Gateway và chi phí xử lý dữ liệu của NAT rất cao. Cách rẻ nhất?

<details markdown="1"><summary>Đáp án</summary>
Tạo gateway endpoint cho S3 và gắn vào route table của private subnet. Traffic tới S3 đi thẳng qua endpoint, không qua NAT, và gateway endpoint không tính phí. Interface endpoint cho S3 cũng tránh được NAT nhưng tính phí theo giờ và GB, chỉ cần khi truy cập từ on-premises.
</details>

**4.** Một công ty cần tránh mất dữ liệu khi một AZ hỏng cho database MySQL trên RDS, đồng thời giảm tải các báo cáo đọc nặng. Cần bật gì?

<details markdown="1"><summary>Đáp án</summary>
Hai thứ khác nhau cho hai mục tiêu: Multi-AZ để có standby đồng bộ ở AZ khác và failover tự động (standby dạng một instance không nhận truy vấn đọc), và một hoặc nhiều read replica để chạy báo cáo. Hoặc dùng Multi-AZ DB cluster (hai standby đọc được) hay chuyển sang Aurora, nơi replica vừa nhận đọc vừa là đích failover.
</details>

**5.** Đội bảo mật muốn biết khi nào có ai mở cổng 22 cho 0.0.0.0/0 trong security group, và tự động sửa lại. Chọn gì?

<details markdown="1"><summary>Đáp án</summary>
AWS Config rule (managed rule `restricted-ssh`) phát hiện security group vi phạm, kèm remediation bằng Systems Manager Automation để gỡ rule. Hoặc EventBridge bắt sự kiện `AuthorizeSecurityGroupIngress` từ CloudTrail rồi gọi Lambda sửa lại. CloudWatch chỉ đo metric; GuardDuty phát hiện mối đe doạ chứ không kiểm tra cấu hình.
</details>

Bài 54, bài cuối của series, là 30 câu hỏi tình huống theo bốn domain của đề, mỗi câu có giải thích vì sao đáp án đúng và vì sao các đáp án còn lại sai.
