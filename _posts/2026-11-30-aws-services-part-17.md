---
layout: post
title:  "240. AWS service cơ bản (Bài 17: EC2 Auto Scaling – tự thêm bớt server theo tải)."
date:   2026-11-30 05:40:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, EC2]
image: assets/images/post_240/aws-ec2-autoscaling.png
series: aws-services
---
[Bài trước](/aws-services-part-16/) là <mark>DynamoDB</mark>. Giờ về lại tính toán với nhóm EC2, bắt đầu từ **EC2 Auto Scaling**.

#### Là gì và giải quyết vấn đề gì
Với một VPS, tải tăng thì bạn nâng cấu hình bằng tay hoặc thêm máy bằng tay, tải giảm vẫn trả tiền như cũ. <mark>EC2 Auto Scaling</mark> làm hai việc: **giữ số lượng máy EC2 đúng như mong muốn** (máy chết thì tự thay) và **tăng giảm số máy theo tải**. Nó quản lý một nhóm gọi là <mark>Auto Scaling Group</mark> (ASG).

Nó giải quyết cả tính sẵn sàng (một máy hỏng không làm sập dịch vụ) lẫn chi phí (giờ thấp điểm chạy ít máy).

#### Khái niệm cần nhớ
- **Launch template**: bản mẫu mô tả máy sẽ tạo (AMI, loại instance, <mark>Security Group</mark>, key, user data, IAM role). ASG tạo mọi máy từ đây.
- **Số lượng**: ba con số **min**, **max** và **desired**. ASG luôn cố giữ số máy thực tế bằng desired, trong khoảng min đến max.
- **Chính sách scaling**: **target tracking** (giữ một chỉ số quanh mức mục tiêu, ví dụ CPU trung bình), **step/simple scaling** (theo ngưỡng <mark>CloudWatch Alarm</mark>), **scheduled** (theo lịch), và predictive scaling.
- **Health check**: kiểm tra bằng trạng thái EC2, hoặc thêm kiểm tra của <mark>ALB</mark>. Máy không khoẻ sẽ bị thay.
- **Nhiều Availability Zone**: ASG trải máy ra nhiều AZ trong các subnet được chọn.

#### Khi nào dùng, khi nào không

| Tình huống | Gợi ý |
|---|---|
| Web/API stateless đứng sau ALB, tải biến động | Rất hợp |
| Muốn tự phục hồi: giữ đúng N máy | Hợp, kể cả khi tải ổn định |
| Ứng dụng giữ trạng thái trên đĩa của máy | Cần tách trạng thái ra ngoài trước |
| Chạy container | Cân nhắc ECS/EKS, có cơ chế scaling riêng |
| Một máy duy nhất, ít quan trọng | Có thể thừa |

#### Chi phí
**Bản thân Auto Scaling không tính phí**; bạn trả tiền cho các tài nguyên nó tạo (EC2, EBS, load balancer, CloudWatch nếu dùng giám sát chi tiết). Lợi ích tài chính đến từ việc chạy đúng số máy cần thiết. Có thể kết hợp nhiều kiểu mua (on-demand, Spot) trong một nhóm để giảm chi phí.

#### Lưu ý khi làm thật
- **Cooldown và warm-up quá ngắn**: máy mới chưa sẵn sàng mà đã đo tải rồi thêm tiếp, dẫn đến thêm quá tay hoặc dao động liên tục.
- **Ứng dụng không stateless**: máy bị thu về làm mất dữ liệu cục bộ và phiên người dùng.
- **Max quá cao** khi có sự cố (ví dụ vòng lặp gây tải) có thể phình tiền nhanh. Đặt max hợp lý và có alarm chi phí.
- **User data chậm hoặc lỗi**: máy lên nhưng chưa sẵn sàng; dùng AMI dựng sẵn để khởi động nhanh và ổn định.
- **Health check chỉ dùng EC2**: ứng dụng treo mà máy vẫn "running" thì không bị thay. Bật health check của ALB.
- **Scale in** có thể cắt máy đang xử lý request; dùng connection draining và scale-in protection khi cần.

#### Tóm tắt
- Auto Scaling giữ đúng số máy và co giãn theo tải, tự thay máy hỏng.
- Cốt lõi là launch template, min/max/desired và chính sách scaling.
- Miễn phí dịch vụ, trả tiền cho tài nguyên bên dưới.
- Chỉ hiệu quả khi ứng dụng stateless và health check đúng.

Bài tiếp theo: [Elastic IP](/aws-services-part-18/)
