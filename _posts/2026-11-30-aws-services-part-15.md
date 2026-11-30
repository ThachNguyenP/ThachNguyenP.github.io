---
layout: post
title:  "238. AWS service cơ bản (Bài 15: DAX – cache trong bộ nhớ dành riêng cho DynamoDB)."
date:   2026-11-30 05:20:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, DAX]
image: assets/images/post_238/aws-dax.png
series: aws-services
---
[Bài trước](/aws-services-part-14/) là <mark>CodePipeline</mark>. Chuyển sang nhóm dữ liệu với một dịch vụ khá chuyên biệt: **DAX**, đi kèm <mark>DynamoDB</mark> ở bài sau.

#### Là gì và giải quyết vấn đề gì
<mark>DAX</mark> (DynamoDB Accelerator) là một **cache trong bộ nhớ, do AWS quản lý, chỉ dành cho DynamoDB**. Nó đặt giữa ứng dụng và bảng DynamoDB: yêu cầu đọc nào đã có trong cache thì trả về với độ trễ cỡ micro giây thay vì mili giây, không tốn thêm lượt đọc trên bảng.

Nếu bạn quen tự dựng Redis hay Memcached để cache trước database, DAX là phiên bản "cắm là chạy" cho riêng DynamoDB: bạn **không phải viết logic cache** (kiểm tra cache, nạp lại, xoá cache). Ứng dụng chỉ đổi endpoint và dùng SDK có hỗ trợ DAX, còn lại DAX tự lo.

#### Khái niệm cần nhớ
- **Cluster DAX**: gồm một node chính và các node đọc (read replica), nên đặt ở nhiều <mark>Availability Zone</mark> để chịu lỗi. Cluster chạy trong VPC của bạn.
- **Item cache và query cache**: item cache lưu kết quả đọc theo khoá; query cache lưu kết quả của các truy vấn.
- **TTL của cache**: dữ liệu trong cache hết hạn sau một khoảng thời gian cấu hình.
- **Write-through**: ghi qua DAX thì DAX ghi xuống DynamoDB đồng thời cập nhật cache của nó.
- **Tính nhất quán**: DAX phục vụ **eventually consistent read**. Cần strongly consistent thì request được chuyển thẳng tới DynamoDB, không hưởng cache.

#### Khi nào dùng, khi nào không

| Tình huống | DAX |
|---|---|
| Đọc nhiều, lặp lại trên cùng nhóm key ("hot key"), cần độ trễ micro giây | Rất hợp |
| Tải đọc cao khiến chi phí đọc DynamoDB tăng | Hợp, giảm lượt đọc |
| Ứng dụng chủ yếu ghi, hoặc ít đọc lại cùng dữ liệu | Không hợp |
| Bắt buộc strongly consistent | Không giúp được |
| Chỉ cần độ trễ mili giây là đủ, tải vừa phải | Thừa, thêm chi phí |

#### Chi phí
DAX tính tiền theo **giờ chạy của node**, tuỳ loại node bạn chọn và số node trong cluster. Nghĩa là nó là một khoản **cố định theo thời gian**, chạy cả khi không có request, khác với DynamoDB on-demand tính theo lượt. Cần tối thiểu vài node để có tính sẵn sàng cao. Đơn giá từng loại node xem trên trang giá.

#### Lưu ý khi làm thật
- **Tưởng DAX tăng tốc mọi thứ**: ghi không nhanh hơn, và đọc strongly consistent bỏ qua cache.
- **Dữ liệu cũ (stale)**: do TTL, bạn có thể đọc dữ liệu chưa kịp cập nhật nếu có ai ghi thẳng vào DynamoDB, không qua DAX.
- **Phải ở trong VPC**: ứng dụng ngoài VPC không gọi được cluster. Cần mở <mark>Security Group</mark> đúng cổng cho nhóm ứng dụng.
- **Cần client DAX** của SDK tương ứng, không phải client DynamoDB thường.
- Cần quyền IAM cho cluster truy cập bảng DynamoDB thay mặt bạn.
- Đo trước: nhiều trường hợp chọn lại thiết kế key hoặc dùng cache ở tầng ứng dụng đã đủ.

#### Tóm tắt
- DAX là cache trong bộ nhớ chuyên cho DynamoDB, không cần tự viết logic cache.
- Hợp cho workload đọc nhiều, lặp lại, cần độ trễ cực thấp.
- Tính tiền theo giờ node, nên chỉ đáng khi lợi ích đo được.
- Đọc strongly consistent và ghi không được hưởng lợi.

Bài tiếp theo: [DynamoDB](/aws-services-part-16/)
