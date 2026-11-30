---
layout: post
title:  "256. AWS service cơ bản (Bài 33: Security Group – tường lửa cho từng tài nguyên)."
date:   2026-11-30 08:20:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, VPC]
image: assets/images/post_256/aws-security-group.png
series: aws-services
---
[Bài trước](/aws-services-part-32/) là S3. Bài này nói về lớp bảo vệ bạn sẽ đụng tới ở hầu như mọi service chạy trong VPC: **Security Group**.

#### Là gì và giải quyết vấn đề gì
Trên VPS, bạn cấu hình tường lửa bằng ufw hay iptables, và dễ quên mất mình đã mở cổng nào. <mark>Security Group</mark> (SG) là tường lửa ảo gắn **vào từng tài nguyên** (EC2, RDS, ALB, ElastiCache, Lambda trong VPC...) chứ không gắn vào cả mạng. Nó quyết định traffic nào được vào (<mark>inbound</mark>) và ra (<mark>outbound</mark>) tài nguyên đó.

Cái hay là bạn có thể mô tả quan hệ theo kiểu "chỉ app mới được nói chuyện với database", thay vì nhớ dải IP.

#### Khái niệm cần nhớ
- **Chỉ có luật cho phép (allow)**. Không có luật từ chối. Mặc định inbound bị chặn hết, outbound mở hết.
- **Stateful**: nếu bạn cho phép một request đi vào, phản hồi của nó tự động được đi ra mà không cần luật riêng.
- **Nguồn là một SG khác**: thay vì IP, luật có thể ghi "cho phép từ security group của ALB". Mọi tài nguyên mang SG đó đều được vào, dù IP đổi liên tục.
- **Gắn nhiều SG**: một tài nguyên có thể mang nhiều SG, quyền hạn là phép **cộng** của tất cả luật.
- **Luật gồm**: giao thức, cổng (hoặc dải cổng), và nguồn hay đích.

So sánh với lớp bảo vệ còn lại của VPC:

| | Security Group | Network ACL |
|---|---|---|
| Phạm vi | Từng tài nguyên | Cả subnet |
| Loại luật | Chỉ cho phép | Cho phép và từ chối |
| Trạng thái | Stateful | Stateless |
| Dùng thường xuyên | Rất thường | Hiếm, khi cần chặn cứng |

#### Khi nào dùng, khi nào không
Gần như luôn luôn dùng, vì tài nguyên trong VPC nào cũng phải có SG. Câu hỏi thực tế là thiết kế thế nào: một SG cho mỗi vai trò (alb, app, db, cache). Chuỗi điển hình: internet vào ALB qua cổng 443, ALB vào app qua cổng ứng dụng, app vào database qua cổng database. Chỉ ALB cần mở ra internet.

Cần chặn một IP độc hại cụ thể thì SG không làm được (vì không có luật từ chối); lúc đó dùng Network ACL hoặc WAF.

#### Chi phí
Security Group **miễn phí**. Bạn chỉ trả tiền cho tài nguyên và lưu lượng. Có giới hạn số luật mỗi SG và số SG mỗi giao diện mạng, nhưng giới hạn này nâng được; đừng nhớ số, hãy tra khi cần.

#### Lưu ý khi làm thật
- Đừng mở <mark>0.0.0.0/0</mark> cho SSH hay cổng database. Đây là lỗi kinh điển. Với EC2, dùng Session Manager thay vì mở cổng 22.
- Hãy tham chiếu SG theo SG khác thay vì IP, cấu hình sẽ không hỏng khi tài nguyên đổi địa chỉ.
- Đặt tên và mô tả rõ ràng. Một đống SG tên "launch-wizard-1" sau này không ai dám xoá.
- Outbound mặc định mở toàn bộ; môi trường nghiêm ngặt có thể siết lại, nhưng nhớ vẫn phải cho phép ra các endpoint cần dùng.
- Sửa luật có hiệu lực gần như tức thì và áp cho mọi tài nguyên đang mang SG đó, nên sửa SG dùng chung cần cẩn thận.
- SG thuộc về một VPC cụ thể, không dùng chéo VPC theo cách thông thường.

#### Tóm tắt
- <mark>Security Group</mark> là tường lửa stateful, chỉ có luật cho phép, gắn theo từng tài nguyên.
- Thiết kế theo vai trò và để SG này tham chiếu SG kia.
- Miễn phí, nhưng đừng bao giờ mở cổng quản trị hay database ra toàn internet.

Bài tiếp theo: [SES](/aws-services-part-34/)
