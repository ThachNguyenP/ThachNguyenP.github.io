---
layout: post
title:  "241. AWS service cơ bản (Bài 18: Elastic IP – địa chỉ IP công khai cố định)."
date:   2026-11-30 05:50:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, EC2]
image: assets/images/post_241/aws-ec2-eip.png
series: aws-services
---
[Bài trước](/aws-services-part-17/) là <mark>EC2 Auto Scaling</mark>. Bài này ngắn: về **Elastic IP**, thứ mà người mới hay hiểu nhầm.

#### Là gì và giải quyết vấn đề gì
Mặc định, một EC2 có IP công khai **tự cấp và không cố định**: dừng rồi bật lại là IP đổi. Ở VPS bạn quen với IP tĩnh gắn cố định, nên đây là điểm khác. <mark>Elastic IP</mark> (EIP) là một địa chỉ IPv4 công khai **thuộc về tài khoản của bạn**, bạn gắn vào instance hoặc network interface, và nó **giữ nguyên** cho đến khi bạn tự giải phóng. Muốn chuyển sang máy khác khi máy cũ hỏng thì chỉ cần gắn lại.

Dùng khi bên thứ ba cần **whitelist IP** của bạn (ngân hàng, đối tác, tường lửa cũ), hoặc khi bạn cần một IP đứng yên cho máy đơn lẻ.

#### Khái niệm cần nhớ
- **Cấp phát (allocate) và gắn (associate)**: hai bước riêng. Cấp phát lấy IP về tài khoản, gắn mới đưa nó vào một tài nguyên.
- **Gắn vào ENI hoặc instance**: gắn với một network interface hoặc instance, hoặc là IP của <mark>NAT Gateway</mark> công khai.
- **Theo Region**: EIP chỉ dùng trong Region nơi nó được cấp.
- **Có hạn mức** số EIP mỗi Region theo mặc định; xem tài liệu cho con số hiện hành, có thể xin tăng.
- **Remap nhanh**: chuyển EIP sang máy dự phòng là cách failover thủ công đơn giản.

#### Khi nào dùng, khi nào không

| Tình huống | Elastic IP |
|---|---|
| Đối tác bắt buộc whitelist IP nguồn của bạn | Hợp |
| Máy đơn, cần IP không đổi sau khi dừng/bật | Hợp |
| Web sau <mark>ALB</mark> | Không cần, dùng DNS của ALB và <mark>Route 53</mark> |
| Nhóm Auto Scaling, máy đến và đi liên tục | Không hợp, mỗi máy một EIP không thực tế |
| Chỉ cần tên miền ổn định | Dùng DNS thay vì IP |

Quy tắc của tôi: **ưu tiên tên DNS, chỉ dùng IP cố định khi buộc phải**.

#### Chi phí
Chuyện tiền ở đây là điểm hay gây bất ngờ. AWS tính phí cho **địa chỉ IPv4 công khai**, bao gồm cả Elastic IP, theo giờ, và áp dụng cho cả IP đang gắn lẫn IP **cấp rồi để không**. Cách tính chính xác thay đổi theo thời gian, nên hãy xem trang giá của AWS (mục public IPv4 address) thay vì dựa vào trí nhớ. Điều chắc chắn là IP để không gắn vào đâu vẫn tốn tiền.

#### Lưu ý khi làm thật
- **Quên giải phóng (release)** EIP sau khi xoá máy: khoản phí nhỏ nhưng chạy mãi.
- **Nhầm EIP với IP công khai tự cấp**: IP tự cấp sẽ mất khi dừng máy.
- **Chuyển IP sang tài khoản/Region khác** không đơn giản như tưởng; cần lên kế hoạch.
- **Đổi IP làm hỏng whitelist** của đối tác: giữ EIP, đừng giải phóng rồi xin lại vì sẽ nhận IP khác.
- **Bảo mật**: có IP công khai không có nghĩa phải mở cổng; vẫn chặn bằng <mark>Security Group</mark>.
- Cân nhắc IPv6 hoặc các hướng không cần IPv4 công khai khi có thể.

#### Tóm tắt
- Elastic IP là IPv4 công khai cố định, thuộc tài khoản, gắn/chuyển được giữa các tài nguyên.
- Chỉ dùng khi cần whitelist hoặc IP đứng yên; còn lại ưu tiên DNS.
- IPv4 công khai có tính phí, kể cả khi để không.
- Nhớ giải phóng EIP không dùng.

Bài tiếp theo: [EC2 Instance](/aws-services-part-19/)
