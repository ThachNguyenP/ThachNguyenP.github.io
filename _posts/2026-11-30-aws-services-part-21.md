---
layout: post
title:  "244. AWS service cơ bản (Bài 21: ECS – chạy container không cần tự dựng cluster)."
date:   2026-11-30 06:20:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, ECS]
image: assets/images/post_244/aws-ecs.png
series: aws-services
---
[Bài trước](/aws-services-part-20/) mình đã có image nằm trong ECR. Có image rồi thì phải có chỗ chạy nó, và đó là việc của <mark>ECS</mark> (Elastic Container Service).

#### Là gì và giải quyết vấn đề gì
Hồi dùng VPS, tôi chạy container bằng cách SSH vào máy rồi gõ lệnh chạy. Máy chết thì container chết theo, deploy bản mới thì tự lo chuyện dừng bản cũ, muốn chạy 3 bản thì phải tự nghĩ cách chia tải. <mark>ECS</mark> là **bộ điều phối container** do AWS vận hành: bạn khai báo "tôi muốn 3 container từ image này, mỗi cái bấy nhiêu CPU và RAM", ECS lo việc đặt chúng lên máy, khởi động lại khi chết, thay dần bản cũ bằng bản mới. Nó đơn giản hơn Kubernetes nhiều, và là lựa chọn quen thuộc cho đội nhỏ.

#### Khái niệm cần nhớ
- <mark>Task definition</mark>: bản mô tả "một nhóm container chạy cùng nhau": image nào, CPU, RAM, biến môi trường, port, role. Mỗi lần sửa là ra một revision mới, giống như phiên bản của một file cấu hình.
- <mark>Task</mark>: một lần chạy thực tế của task definition (một hoặc vài container cùng sống chết).
- <mark>Service</mark>: giữ cho luôn có đúng N task đang chạy, tự thay task chết, và gắn với load balancer nếu cần. Chạy web thì dùng service.
- <mark>Cluster</mark>: nhóm logic để chứa các service và task.
- <mark>Launch type</mark>: chạy trên đâu. <mark>Fargate</mark> là AWS lo máy, bạn không thấy server. <mark>EC2</mark> là bạn tự quản các máy EC2 làm nền.

| | Fargate | EC2 launch type |
|---|---|---|
| Quản lý máy | Không | Bạn vá lỗi, mở rộng máy |
| Tính tiền | Theo CPU/RAM của task, theo thời gian chạy | Theo máy EC2, dù chạy đầy hay vơi |
| Linh hoạt (GPU, cấu hình máy) | Hạn chế | Cao |
| Phù hợp | Đa số dự án nhỏ và vừa | Tải lớn ổn định, cần tối ưu chi phí hoặc cần phần cứng đặc biệt |

#### Khi nào dùng, khi nào không
**Dùng** khi bạn đã đóng gói ứng dụng thành container và muốn chạy ổn định, deploy không downtime, tích hợp sẵn với ALB, CloudWatch, IAM. Ngoài service chạy liên tục, ECS còn chạy được task một lần (job, migration) và task theo lịch.

**Không nên** khi ứng dụng chỉ là một hàm nhỏ chạy theo sự kiện (Lambda gọn hơn), hoặc khi đội đã đầu tư sâu vào Kubernetes và cần hệ sinh thái của nó (khi đó nhìn sang EKS).

#### Chi phí
Bản thân ECS không tính phí điều phối. Bạn trả tiền cho thứ nó chạy: với Fargate là CPU và RAM cấp cho task theo thời gian chạy, với EC2 là tiền các máy EC2. Cộng thêm các khoản phụ như load balancer, log CloudWatch, traffic đi ra ngoài. Cấp dư CPU/RAM cho task là cách đốt tiền phổ biến nhất.

#### Lưu ý khi làm thật
- Phân biệt hai role: <mark>task execution role</mark> (để ECS kéo image từ ECR và đẩy log) và <mark>task role</mark> (quyền cho code trong container gọi S3, SQS...). Nhầm hai cái này là lỗi gặp hoài.
- Task trong private subnet cần đường ra internet (NAT) hoặc VPC endpoint để kéo image từ ECR, nếu không task kẹt ở trạng thái không khởi động được.
- Đặt <mark>health check</mark> đúng, và thời gian chờ khởi động (grace period) đủ dài, kẻo service giết task đang khởi động rồi tạo lại liên tục.
- Đừng dùng tag <mark>latest</mark> cho image; dùng tag cố định theo commit để rollback được.
- Không lưu dữ liệu trong container; task có thể bị thay bất cứ lúc nào.

#### Tóm tắt
- <mark>ECS</mark> là bộ điều phối container của AWS: bạn khai báo trạng thái mong muốn, nó giữ cho đúng như vậy.
- Task definition mô tả, task là bản chạy, service giữ số lượng, cluster là nhóm chứa.
- Chọn Fargate nếu muốn khỏi quản máy, EC2 khi cần kiểm soát hoặc tối ưu chi phí ở quy mô lớn.

Bài tiếp theo: [ECS Auto Scaling](/aws-services-part-22/)
