---
layout: post
title:  "261. AWS service cơ bản (Bài 38: VPC – mạng riêng cho mọi thứ)."
date:   2026-11-30 09:10:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, VPC]
image: assets/images/post_261/aws-vpc.png
series: aws-services
---
[Bài trước](/aws-services-part-37/) là SSM Parameter Store. Bài cuối này quay về nền móng mà mọi bài trước đều đứng trên: **VPC**.

#### Là gì và giải quyết vấn đề gì
Trên VPS, bạn nhận một máy với một địa chỉ IP công khai và đó là toàn bộ "mạng" của bạn. Khi có nhiều máy, bạn muốn database không lộ ra internet, các máy nói chuyện với nhau qua mạng nội bộ, chỉ một cửa duy nhất đi ra ngoài. <mark>VPC</mark> (Virtual Private Cloud) là **mạng riêng ảo** của bạn trên AWS: một khoảng địa chỉ IP bạn tự chọn, chia thành các mạng con, có bảng định tuyến, cổng ra internet, và lớp tường lửa. Hầu hết service chạy thật (EC2, RDS, ElastiCache, ECS) đều nằm trong một VPC.

#### Khái niệm cần nhớ
- **CIDR**: dải địa chỉ của VPC, ví dụ một khối /16. Chọn kỹ ngay từ đầu vì khó đổi, và tránh trùng với mạng khác nếu sau này muốn nối với nhau.
- **Subnet**: chia nhỏ VPC, mỗi subnet nằm trong **một AZ**. <mark>Public subnet</mark> có đường ra internet trực tiếp, <mark>private subnet</mark> thì không.
- **Route table**: quy định traffic của subnet đi đâu. Một subnet là "public" chính vì bảng định tuyến của nó trỏ ra <mark>Internet Gateway</mark>.
- **NAT Gateway**: cho phép máy trong private subnet đi **ra** internet (cập nhật, gọi API) nhưng không cho ai từ ngoài đi vào.
- **Security Group và Network ACL**: hai lớp lọc traffic, lần lượt ở mức tài nguyên và mức subnet (xem bài 33).
- **VPC Endpoint**: cho phép truy cập S3, DynamoDB và nhiều service khác bằng mạng nội bộ AWS, không đi qua internet hay NAT.

#### Khi nào dùng, khi nào không
Bạn gần như luôn dùng VPC. Mỗi tài khoản có sẵn một **default VPC** để thử nhanh, nhưng với hệ thống thật nên tự dựng VPC riêng với cấu trúc rõ ràng.

| Tầng | Đặt ở | Ví dụ |
|---|---|---|
| Tiếp nhận từ internet | Public subnet | ALB, NAT Gateway |
| Ứng dụng | Private subnet | ECS, EC2 |
| Dữ liệu | Private subnet, tách riêng | RDS, ElastiCache |

Nên trải subnet qua ít nhất **hai AZ** để chịu được sự cố một AZ.

#### Chi phí
Bản thân VPC, subnet, route table, Security Group đều **miễn phí**. Tiền phát sinh nằm ở các thành phần đi kèm: **NAT Gateway** tính theo giờ cộng theo dữ liệu đi qua (thường là khoản bất ngờ nhất), một số loại VPC Endpoint tính theo giờ và dữ liệu, địa chỉ IPv4 công khai có phí, và dữ liệu truyền giữa các AZ hay ra internet cũng tính tiền.

#### Lưu ý khi làm thật
- Đặt database và cache ở **private subnet**, đừng gắn IP công khai.
- NAT Gateway đắt; với môi trường dev có thể dùng ít NAT hơn, và dùng **Gateway Endpoint** cho S3 để giảm lưu lượng qua NAT.
- Chọn CIDR đủ rộng, không trùng dải mạng công ty hay VPC khác, nếu không sau này khó <mark>peering</mark> hay nối VPN.
- Subnet thuộc một AZ nên đừng đặt mọi thứ vào một subnet.
- Khi tài nguyên không ra được internet, hãy kiểm tra theo thứ tự: route table, NAT, Security Group, Network ACL.
- Bật **VPC Flow Logs** khi cần điều tra traffic bị chặn.

#### Tóm tắt
- <mark>VPC</mark> là mạng riêng ảo: CIDR, subnet, route table, gateway.
- Public subnet cho cửa vào, private subnet cho ứng dụng và dữ liệu, trải qua nhiều AZ.
- Bản thân miễn phí, nhưng cẩn thận chi phí NAT Gateway.

#### Tổng kết series
Qua 38 bài, các mảnh ghép đã khớp thành một kiến trúc web điển hình. Người dùng gõ tên miền, **Route 53** trả về ALB hoặc CloudFront, chứng chỉ HTTPS do **ACM** cấp. **ALB** nằm ở public subnet của **VPC** và chuyển request vào ứng dụng chạy trên **ECS** hoặc EC2 ở private subnet, được **Security Group** canh cổng. Ứng dụng đọc dữ liệu từ **RDS hoặc Aurora**, đệm bằng **ElastiCache**, lưu file ở **S3**, lấy cấu hình từ **Parameter Store** và quyền hạn từ **IAM Role**. Việc nặng được đẩy qua **SNS** và **SQS** cho worker hoặc **Lambda** xử lý, mail gửi bằng **SES**. Cuối cùng **CloudWatch** và **CloudTrail** theo dõi mọi thứ, còn **CodePipeline** cùng các bạn lo việc triển khai. Không service nào khó một mình; điều cần học là biết chúng nối với nhau thế nào.

Đây là bài cuối của series, cảm ơn bạn đã đọc.
