---
layout: post
title:  "245. AWS service cơ bản (Bài 22: ECS Auto Scaling – tự tăng giảm số task theo tải)."
date:   2026-11-30 06:30:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, ECS]
image: assets/images/post_245/aws-ecs-appautoscaling.png
series: aws-services
---
[Bài trước](/aws-services-part-21/) service ECS giữ cố định N task. Nhưng traffic không cố định: ban ngày đông, ban đêm vắng. Giữ số task cao cả ngày thì tốn tiền, giữ thấp thì giờ cao điểm sập. Đó là chỗ cần tự co giãn.

#### Là gì và giải quyết vấn đề gì
Khi chạy trên VPS, muốn thêm sức thì tôi phải thuê thêm máy và tự cấu hình, rất chậm. Với ECS, việc co giãn do <mark>Application Auto Scaling</mark> đảm nhận: một dịch vụ chung của AWS, tự chỉnh con số <mark>desired count</mark> của service ECS lên hoặc xuống dựa trên số liệu (metric) trong CloudWatch hoặc theo lịch. Lưu ý đây là co giãn **số task**, khác với Auto Scaling Group co giãn số máy EC2 (bài 17).

#### Khái niệm cần nhớ
- <mark>Scalable target</mark>: đăng ký service ECS với Application Auto Scaling, kèm số task tối thiểu và tối đa. Hai con số này là hàng rào an toàn.
- <mark>Target tracking</mark>: bạn chọn một chỉ số và mức mong muốn (ví dụ CPU trung bình quanh một mức nào đó), hệ thống tự thêm hoặc bớt task để bám theo mức ấy. Đơn giản nhất, nên là lựa chọn mặc định.
- <mark>Step scaling</mark>: bạn tự định nghĩa các bậc: vượt ngưỡng ít thì thêm ít task, vượt nhiều thì thêm nhiều. Gắn với CloudWatch alarm, kiểm soát chi tiết hơn nhưng phải tự tinh chỉnh.
- <mark>Scheduled scaling</mark>: đổi mức tối thiểu và tối đa theo lịch, ví dụ tăng trước giờ khuyến mãi quen thuộc.
- <mark>Cooldown</mark>: thời gian chờ giữa hai lần co giãn để tránh dao động liên tục.

| Cách | Khi hợp |
|---|---|
| Target tracking | Tải thay đổi liên tục, muốn cấu hình ít mà hiệu quả |
| Step scaling | Cần phản ứng khác nhau theo mức độ quá tải |
| Scheduled | Tải có quy luật theo giờ, theo ngày |

Chỉ số thường dùng cho target tracking: CPU, bộ nhớ của service, hoặc số request mỗi target qua ALB. Web thì số request mỗi target thường phản ánh tải sát hơn CPU.

#### Khi nào dùng, khi nào không
**Dùng** khi tải biến động và bạn chạy từ hai task trở lên sau load balancer. Kết hợp target tracking cho tải bất ngờ và scheduled cho tải đã biết trước là cách hay.

**Không cần** nếu tải gần như phẳng, hoặc ứng dụng không scale ngang được (giữ trạng thái trong bộ nhớ, chỉ chạy được một bản).

#### Chi phí
Bản thân Application Auto Scaling không tính phí. Bạn trả tiền cho các task được tạo thêm, và cho alarm CloudWatch đi kèm với step scaling. Điểm hay là khi vắng khách số task giảm, tiền giảm theo.

#### Lưu ý khi làm thật
- Đặt tối thiểu từ 2 task để có dự phòng, và tối đa hợp lý để một đợt bị tấn công hay vòng lặp lỗi không đẩy hóa đơn lên trời.
- Thu nhỏ (scale in) nên chậm hơn mở rộng (scale out). Thu nhanh dễ khiến tải dồn lại và phải mở lại ngay.
- Task cần thời gian khởi động; nếu ứng dụng khởi động chậm, co giãn sẽ trễ so với tải. Cân nhắc giữ mức tối thiểu cao hơn một chút.
- Các service phía sau (database, API bên thứ ba) không tự co giãn theo. Thêm task mà database nghẹt kết nối thì chỉ chuyển nút thắt đi chỗ khác.
- Nếu task phụ thuộc ALB, đảm bảo health check ổn định, kẻo task mới bị coi là hỏng rồi bị thay liên tục.

#### Tóm tắt
- <mark>Application Auto Scaling</mark> tự chỉnh số task của service ECS giữa mức tối thiểu và tối đa bạn đặt.
- Bắt đầu bằng target tracking; thêm scheduled khi tải có quy luật; step scaling khi cần tinh chỉnh.
- Luôn đặt trần tối đa và nhớ rằng các thành phần phía sau cũng phải chịu được.

Bài tiếp theo: [IAM OIDC](/aws-services-part-23/)
