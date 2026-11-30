---
layout: post
title:  "254. AWS service cơ bản (Bài 31: Route 53 – DNS của AWS)."
date:   2026-11-30 08:00:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, Route53]
image: assets/images/post_254/aws-route53.png
series: aws-services
---
[Bài trước](/aws-services-part-30/) là ElastiCache Redis. Giờ ta ra phía trước hệ thống: làm sao người dùng gõ tên miền mà tới đúng chỗ. Đó là việc của **Route 53**.

#### Là gì và giải quyết vấn đề gì
Trước đây tôi quản DNS ở nhà đăng ký tên miền, bấm vào giao diện của họ để sửa bản ghi. Chạy được, nhưng khi hạ tầng nằm trên AWS thì mỗi lần đổi load balancer lại phải chạy sang chỗ khác sửa bằng tay. <mark>Route 53</mark> là dịch vụ DNS của AWS: vừa lưu bản ghi, vừa trả lời truy vấn DNS trên hệ thống máy chủ phân tán toàn cầu, vừa có thể đăng ký tên miền, vừa **kiểm tra sức khoẻ** để chuyển hướng khi một đầu chết.

Điểm mạnh nhất là nó **hiểu các tài nguyên AWS**: bản ghi có thể trỏ thẳng vào ALB, CloudFront, S3 website mà không cần biết địa chỉ IP.

#### Khái niệm cần nhớ
- **Hosted zone**: "tập hợp bản ghi" của một tên miền. Có <mark>public hosted zone</mark> (trả lời cho cả internet) và <mark>private hosted zone</mark> (chỉ trả lời bên trong VPC bạn gắn vào).
- **Bản ghi thông dụng**: <mark>A</mark> (tên sang IPv4), <mark>AAAA</mark> (IPv6), <mark>CNAME</mark> (tên sang tên), <mark>MX</mark> (mail), <mark>TXT</mark> (xác minh, SPF).
- **Alias record**: loại bản ghi riêng của Route 53, trỏ tới tài nguyên AWS, dùng được cả ở **gốc tên miền** (apex) nơi CNAME không được phép, và truy vấn tới alias không bị tính tiền.
- **Routing policy**: cách Route 53 chọn câu trả lời: <mark>simple</mark>, <mark>weighted</mark> (chia tỷ lệ), <mark>latency</mark> (vùng gần nhất), <mark>failover</mark> (chính/dự phòng), <mark>geolocation</mark>.
- **Health check**: Route 53 gọi thử endpoint của bạn; nếu hỏng thì bản ghi đó bị loại khỏi câu trả lời.

#### Khi nào dùng, khi nào không
| Nhu cầu | Gợi ý |
|---|---|
| Trỏ tên miền tới ALB, CloudFront | Route 53 với alias, gần như tối ưu |
| Chuyển dần traffic sang phiên bản mới | Weighted |
| Tên nội bộ trong VPC (ví dụ db.noi-bo) | Private hosted zone |
| Tên miền đã ổn ở nhà cung cấp khác, ít thay đổi | Có thể giữ nguyên, chỉ chuyển khi cần tích hợp |
| Chỉ cần đăng ký tên miền rẻ nhất | Nhà đăng ký chuyên dụng có thể rẻ hơn |

Bạn không bắt buộc phải đăng ký tên miền ở AWS. Có thể mua ở nơi khác rồi trỏ **name server** về hosted zone của Route 53.

#### Chi phí
Tính theo **hosted zone mỗi tháng**, cộng **số truy vấn DNS**, cộng phí **health check** nếu dùng. Truy vấn alias tới tài nguyên AWS thường không mất phí. Đăng ký tên miền tính theo năm, tuỳ đuôi tên miền. Nhìn chung rất rẻ so với toàn hệ thống, nhưng nhiều hosted zone thừa sẽ cộng dồn.

#### Lưu ý khi làm thật
- Sau khi tạo hosted zone, phải **đổi name server ở nhà đăng ký** sang 4 name server mà Route 53 cấp, nếu không bản ghi không có hiệu lực.
- Dùng alias thay vì CNAME cho tài nguyên AWS, và đừng tạo CNAME ở gốc tên miền.
- <mark>TTL</mark> cao làm thay đổi lan chậm. Trước ngày chuyển hệ thống, hãy hạ TTL xuống vài phút từ trước đó.
- Xoá hosted zone thừa; zone mồ côi vẫn tính tiền.
- Chứng chỉ ACM xác thực bằng DNS có thể tạo bản ghi tự động trong Route 53, rất tiện.

#### Tóm tắt
- <mark>Route 53</mark> là DNS của AWS, tích hợp sâu với ALB, CloudFront và S3.
- Ưu tiên alias record, chọn routing policy hợp nhu cầu, đừng quên đổi name server.
- Chi phí nhỏ nhưng nên dọn zone không dùng.

Bài tiếp theo: [S3](/aws-services-part-32/)
