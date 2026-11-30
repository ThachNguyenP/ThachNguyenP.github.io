---
layout: post
title:  "227. AWS service cơ bản (Bài 4: AWS Batch – chạy job nặng theo lô)."
date:   2026-11-30 03:30:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, Batch]
image: assets/images/post_227/aws-batch.png
series: aws-services
---
[Bài trước](/aws-services-part-3/) nói chuyện deploy cho dịch vụ chạy liên tục. Bài này là loại tải ngược lại: những **job chạy một lúc rồi kết thúc**, như xử lý video, tính báo cáo, huấn luyện mô hình.

#### Là gì và giải quyết vấn đề gì
Trên VPS, job nặng thường được đặt bằng cron hoặc một script chạy tay trên máy to. Máy đó phải bật cả ngày dù job chỉ chạy hai tiếng, và khi có 100 job cùng lúc thì bạn tự viết hàng đợi. **AWS Batch** lo việc đó: bạn nộp job, Batch **dựng máy tính toán đúng lúc cần**, xếp lịch, chạy container, rồi thu máy về khi hết việc. Bản thân Batch không tính phí, bạn chỉ trả tiền tài nguyên chạy job.

#### Khái niệm cần nhớ
- **Job definition**: mô tả job, gồm image container, CPU, bộ nhớ, lệnh chạy, biến môi trường, IAM role.
- **Job queue**: hàng đợi nhận job, có mức **ưu tiên**; job đợi cho tới khi có chỗ chạy.
- **Compute environment**: nơi job thật sự chạy, loại **EC2** (có thể dùng **Spot** cho rẻ) hoặc **Fargate**. Đặt số vCPU tối thiểu bằng 0 thì không có việc là không tốn tiền máy.
- **Array job**: một lần nộp nhưng sinh ra hàng nghìn job con giống nhau, mỗi job tự biết chỉ số của mình, hợp để chia nhỏ dữ liệu.
- **Phụ thuộc giữa job**: job B chỉ chạy sau khi job A xong.

#### Khi nào dùng, khi nào không
| Nhu cầu | Chọn |
|---|---|
| Job chạy từ vài phút tới nhiều giờ, số lượng lớn, cần xếp hàng | **AWS Batch** |
| Hàm ngắn, dưới 15 phút, kích hoạt theo sự kiện | Lambda |
| Dịch vụ chạy liên tục | ECS / EC2 |
| Luồng nhiều bước có rẽ nhánh | Step Functions (có thể gọi Batch) |

Dấu hiệu để chọn Batch: bạn thấy mình đang viết hàng đợi và scheduler cho job nặng.

#### Chi phí
Batch miễn phí, trả tiền cho **EC2 hoặc Fargate** mà job dùng, theo thời gian chạy. Dùng **Spot** có thể rẻ đi nhiều nhưng máy có thể bị thu hồi giữa chừng.

#### Lưu ý khi làm thật
- Job trên Spot phải **chịu được bị ngắt**: lưu tiến độ ra S3, cho phép retry.
- Đặt **retry** và **timeout** cho job, nếu không một job treo sẽ giữ máy mãi.
- Khởi động máy mới mất thời gian, nên Batch hợp với job dài hơn là job vài giây.
- Compute environment đặt trong subnet cần đường ra internet hoặc VPC endpoint để kéo image và gọi S3.
- Giới hạn <mark>maxvCpus</mark> để một lỗi đẩy nghìn job không biến thành hoá đơn khổng lồ.

#### Tóm tắt
- AWS Batch tự dựng máy, xếp hàng và chạy job container theo lô, xong là thu máy.
- Khái niệm cốt lõi: job definition, job queue, compute environment.
- Hợp với job nặng, số lượng lớn; nhớ giới hạn vCPU và xử lý Spot bị ngắt.

Bài tiếp theo: [CloudFront – CDN phân phối nội dung](/aws-services-part-5/)
