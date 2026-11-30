---
layout: post
title:  "242. AWS service cơ bản (Bài 19: EC2 Instance – máy chủ ảo, nền tảng của AWS)."
date:   2026-11-30 06:00:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, EC2]
image: assets/images/post_242/aws-ec2-instance.png
series: aws-services
---
[Bài trước](/aws-services-part-18/) là <mark>Elastic IP</mark>. Giờ đến thứ mà hai bài trước xoay quanh: **EC2 Instance**.

#### Là gì và giải quyết vấn đề gì
<mark>EC2</mark> (Elastic Compute Cloud) cho bạn thuê **máy chủ ảo** theo giờ hoặc giây. Về bản chất nó giống VPS bạn từng dùng: có hệ điều hành, có quyền root, tự cài gì tuỳ ý. Khác biệt là nó nằm trong hệ sinh thái AWS, nên có thể tạo trong vài chục giây, đổi cấu hình, nhân bản từ ảnh, nối với mạng, đĩa, load balancer, IAM... và xoá khi không cần.

Bạn dùng EC2 khi cần toàn quyền kiểm soát môi trường mà các dịch vụ cao cấp hơn (Lambda, ECS Fargate) không cho.

#### Khái niệm cần nhớ
- **AMI**: ảnh máy (hệ điều hành và phần mềm cài sẵn) dùng để tạo instance. Từ máy đang chạy có thể tạo AMI riêng.
- **Instance type**: loại máy, đặt tên theo họ và kích cỡ. Có họ đa dụng, tối ưu tính toán, tối ưu bộ nhớ, tối ưu lưu trữ, có GPU... Chọn theo đặc tính ứng dụng.
- **EBS (đĩa) và instance store**: EBS là đĩa mạng bền, tách khỏi vòng đời máy; instance store là đĩa gắn trực tiếp và **mất dữ liệu khi máy dừng hoặc hỏng**.
- **Security Group, key pair, IAM role**: tường lửa mức máy, khoá đăng nhập SSH, và quyền gọi dịch vụ AWS mà không cần lưu access key trên máy (instance profile).
- **Kiểu mua**: **on-demand**, **Savings Plans / Reserved** (cam kết dài hạn để rẻ hơn), **Spot** (rẻ nhưng có thể bị thu hồi).

#### Khi nào dùng, khi nào không

| Nhu cầu | EC2 | Thay thế |
|---|---|---|
| Cần root, cài phần mềm tuỳ ý, ứng dụng cũ | Hợp | |
| Tải ổn định, chạy 24/7 | Hợp, kèm Savings Plans | |
| Container | Được, nhưng thường lợi hơn với ECS/Fargate | ECS |
| Việc ngắn, hướng sự kiện | Thừa | Lambda |
| Muốn khỏi vá hệ điều hành | Không hợp | Dịch vụ managed |

#### Chi phí
Mô hình chính là **trả theo thời gian chạy** của instance, đơn giá phụ thuộc loại máy, Region và hệ điều hành. Dừng máy thì ngừng tiền compute, nhưng **đĩa EBS vẫn tính phí** theo dung lượng cấp. Ngoài ra còn băng thông ra internet, IPv4 công khai, snapshot. Cam kết dài hạn giảm giá rõ rệt cho tải ổn định, Spot hợp việc chịu được gián đoạn. Đơn giá xem trang giá.

#### Lưu ý khi làm thật
- **Mở SSH cho cả thế giới**: chặn Security Group chỉ cho IP cần thiết, hoặc dùng Session Manager để khỏi mở cổng.
- **Để máy quên chạy**: tài nguyên thử nghiệm không tắt là nguồn hoá đơn bất ngờ. Gắn tag và đặt alarm chi phí.
- **Chọn máy quá lớn** theo cảm tính; hãy đo rồi chỉnh cỡ.
- **Lưu dữ liệu quan trọng trên instance store** hoặc coi máy như "thú cưng" duy nhất: hãy backup và dùng AMI hoặc snapshot.
- **Lưu access key trên máy** thay vì dùng IAM role.
- **Không vá hệ điều hành**: vì đây là trách nhiệm của bạn, khác với dịch vụ managed.
- Bật mã hoá EBS và đặt metadata ở chế độ an toàn (IMDSv2).

#### Tóm tắt
- EC2 là máy chủ ảo toàn quyền, nền móng của nhiều dịch vụ AWS.
- Nắm AMI, instance type, EBS, Security Group, IAM role và kiểu mua.
- Trả theo thời gian chạy; cam kết dài hạn hoặc Spot để tiết kiệm.
- Trách nhiệm vá lỗi, backup, bảo mật máy thuộc về bạn.

Bài tiếp theo: [ECR](/aws-services-part-20/)
