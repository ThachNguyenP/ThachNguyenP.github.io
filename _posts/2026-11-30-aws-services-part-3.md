---
layout: post
title:  "226. AWS service cơ bản (Bài 3: ALB Blue/Green – deploy không downtime)."
date:   2026-11-30 03:20:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, ALB]
image: assets/images/post_226/aws-alb-bg.png
series: aws-services
---
[Bài trước](/aws-services-part-2/) giới thiệu ALB. Bài này là một cách dùng ALB rất đáng biết: **Blue/Green deployment**, deploy phiên bản mới mà người dùng không thấy gián đoạn.

#### Là gì và giải quyết vấn đề gì
Hồi dùng VPS, deploy của tôi là kéo code, restart tiến trình, rồi cầu nguyện. Có vài giây web lỗi, và nếu bản mới hỏng thì phải chạy lại bản cũ trong lúc người dùng đang chờ. **Blue/Green** làm khác: giữ nguyên môi trường đang chạy (**blue**), dựng song song môi trường mới (**green**) chạy phiên bản mới, kiểm tra xong mới **chuyển traffic** sang green. Có sự cố thì chuyển ngược về blue gần như tức thì.

Với ALB, "chuyển traffic" nghĩa là đổi listener trỏ từ target group này sang target group kia.

#### Khái niệm cần nhớ
- **Hai target group**: một cho blue, một cho green, cùng gắn vào một ALB.
- **Weighted forward**: rule của listener có thể chia traffic theo **trọng số** giữa hai target group, ví dụ 100/0, rồi 90/10, rồi 0/100.
- **Cổng test**: nhiều nhóm mở thêm một listener riêng (kiểu cổng phụ) trỏ vào green để kiểm tra trước khi nhận traffic thật.
- **Canary và Linear**: thay vì chuyển hết một lần, đẩy một phần nhỏ trước (canary) hoặc tăng dần đều (linear) rồi theo dõi lỗi.
- **Rollback**: chỉ là đưa trọng số về blue. Blue vẫn còn đó nên cực nhanh.
- Trên ECS, <mark>CodeDeploy</mark> có thể điều khiển cả quy trình này; ECS cũng có kiểu deploy blue/green gốc.

#### Khi nào dùng, khi nào không
| Cách deploy | Ưu | Nhược |
|---|---|---|
| Rolling (thay dần từng task) | Đơn giản, không tốn thêm | Rollback chậm, hai phiên bản chạy lẫn nhau |
| **Blue/Green** | Chuyển sạch, rollback tức thì, test trước được | Tạm thời tốn gấp đôi tài nguyên |

Hợp với dịch vụ quan trọng, deploy thường xuyên, hoặc muốn kiểm thử bản mới bằng traffic thật. Dự án nhỏ, chấp nhận vài giây gián đoạn thì rolling là đủ.

#### Chi phí
Bản thân việc chuyển trọng số **không tính thêm**. Chi phí nằm ở chỗ trong lúc deploy bạn chạy **cả hai môi trường**, cộng thêm ALB và target group thứ hai. Tắt blue sau khi green ổn định là xong.

#### Lưu ý khi làm thật
- **Database là phần khó nhất**: hai phiên bản dùng chung một DB, nên thay đổi schema phải **tương thích ngược** cả hai bản.
- Health check của green phải xanh **trước** khi chuyển trọng số.
- Kết nối đang mở (WebSocket, request dài) trên blue cần thời gian rút, đừng tắt blue ngay.
- Session lưu trong bộ nhớ từng server sẽ mất khi chuyển; lưu session ở nơi chung (như Redis).
- Giữ blue thêm một khoảng sau khi chuyển để còn đường lui.

#### Tóm tắt
- Blue/Green là chạy hai môi trường song song rồi đổi traffic bằng trọng số trên ALB.
- Rollback nhanh, test được trước, đổi lại tốn gấp đôi tài nguyên tạm thời.
- Cẩn thận nhất ở thay đổi schema database.

Bài tiếp theo: [AWS Batch – chạy job nặng theo lô](/aws-services-part-4/)
