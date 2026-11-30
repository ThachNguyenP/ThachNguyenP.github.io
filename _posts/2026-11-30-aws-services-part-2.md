---
layout: post
title:  "225. AWS service cơ bản (Bài 2: ALB – cân bằng tải tầng ứng dụng)."
date:   2026-11-30 03:10:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, ALB]
image: assets/images/post_225/aws-alb.png
series: aws-services
---
[Bài trước](/aws-services/) nói về ACM để có HTTPS. Chứng chỉ đó thường gắn lên một **ALB**, cái cổng vào của hầu hết web app trên AWS.

#### Là gì và giải quyết vấn đề gì
Trên VPS, tôi hay đặt một Nginx phía trước làm reverse proxy, chia request cho vài tiến trình phía sau. Khi cần nhiều máy thì Nginx đó thành điểm chết duy nhất và tôi phải tự lo vá, tự lo scale. **ALB** (Application Load Balancer) là bản AWS vận hành sẵn: nhận request HTTP/HTTPS ở **tầng 7**, nhìn được đường dẫn, host, header, rồi chia cho nhiều server phía sau, và tự trải qua nhiều Availability Zone.

#### Khái niệm cần nhớ
- **Listener**: cổng ALB lắng nghe, ví dụ <mark>80</mark> và <mark>443</mark>. Cổng 443 là nơi gắn chứng chỉ ACM.
- **Rule**: điều kiện trong listener, ví dụ đường dẫn <mark>/api/*</mark> đi nhóm này, host <mark>admin.example.com</mark> đi nhóm kia. Mỗi rule có action như forward, redirect hoặc trả nội dung cố định.
- **Target group**: nhóm đích nhận request: EC2, IP, Lambda, hoặc task ECS. Mỗi nhóm có **health check** riêng.
- **Health check**: ALB gọi định kỳ một đường dẫn (kiểu <mark>/health</mark>), đích nào không đạt thì bị rút khỏi vòng chia tải.
- **Subnet và Security Group**: ALB đặt ở ít nhất hai subnet thuộc hai AZ, và có Security Group riêng.

#### Khi nào dùng, khi nào không
| Loại | Tầng | Hợp với |
|---|---|---|
| **ALB** | 7 (HTTP/HTTPS, gRPC, WebSocket) | Web, API, routing theo path/host |
| **NLB** | 4 (TCP/UDP/TLS) | Giao thức không phải HTTP, cần IP tĩnh, hiệu năng cao |

Web và API thông thường thì chọn ALB. Một server duy nhất, không cần scale thì ALB hơi thừa, nhưng ngay khi cần HTTPS qua ACM, health check hay chạy ECS thì nó gần như mặc định.

#### Chi phí
Tính theo **giờ chạy** cộng với mức dùng, đo bằng đơn vị **LCU** (số kết nối, request, băng thông, số lần đánh giá rule). Có nghĩa là ALB để không cũng tốn tiền theo giờ. Môi trường thử xong nhớ xoá.

#### Lưu ý khi làm thật
- **Security Group chuỗi**: cho Security Group của app chỉ nhận traffic từ Security Group của ALB, không mở ra cả Internet.
- Health check sai đường dẫn hoặc sai mã trả về là nguyên nhân số một của lỗi **502/503** lúc mới dựng.
- <mark>Idle timeout</mark> mặc định ngắn; request chạy lâu hoặc WebSocket cần chỉnh lại.
- Muốn app thấy IP thật của người dùng thì đọc header <mark>X-Forwarded-For</mark>.
- Đặt <mark>deregistration delay</mark> hợp lý để lúc deploy, request đang chạy không bị cắt ngang.

#### Tóm tắt
- ALB là load balancer tầng 7, chia request theo path/host cho các target group.
- Gồm listener, rule, target group và health check; gắn chứng chỉ ACM ở listener 443.
- Trả tiền theo giờ và LCU; bẫy hay gặp là Security Group và health check.

Bài tiếp theo: [ALB Blue/Green – deploy không downtime](/aws-services-part-3/)
