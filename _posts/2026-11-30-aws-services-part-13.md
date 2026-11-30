---
layout: post
title:  "236. AWS service cơ bản (Bài 13: CodeDeploy – tự động triển khai bản mới lên server, ECS, Lambda)."
date:   2026-11-30 05:00:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, CodeDeploy]
image: assets/images/post_236/aws-codedeploy.png
series: aws-services
---
[Bài trước](/aws-services-part-12/) là <mark>CodeCommit</mark>, nơi chứa source. Build xong rồi thì phải đưa bản mới lên chạy, và đó là việc của **CodeDeploy**.

#### Là gì và giải quyết vấn đề gì
Hồi dùng VPS, tôi triển khai bằng cách ssh vào, kéo code, restart service, rồi cầu trời. Có nhiều server thì lặp lại từng con, và lỗi giữa chừng là một số máy chạy bản cũ, số khác bản mới. <mark>CodeDeploy</mark> tự động hoá việc này: nó đưa phiên bản mới lên **từng nhóm máy theo kế hoạch**, kiểm tra, và có thể tự **rollback** nếu hỏng.

CodeDeploy hỗ trợ ba kiểu đích: **EC2 hoặc server on-premises**, **ECS** và **Lambda**.

#### Khái niệm cần nhớ
- **Application và deployment group**: application là tên chung, deployment group là tập đích cụ thể (nhóm EC2 theo tag hoặc <mark>Auto Scaling Group</mark>, một ECS service, một Lambda function).
- **Revision**: gói bản phát hành. Với EC2 là bundle gồm code và file mô tả <mark>AppSpec</mark>, thường nằm trên <mark>S3</mark>.
- **AppSpec**: file mô tả cần copy gì và chạy hook nào ở từng giai đoạn (dừng service cũ, cài, khởi động, kiểm tra).
- **CodeDeploy agent**: với EC2 cần cài agent trên máy để nhận lệnh triển khai. ECS và Lambda không cần.
- **Chiến lược triển khai**: **in-place** (cập nhật ngay trên máy hiện có, theo lô) hoặc **blue/green** (dựng môi trường mới rồi chuyển traffic). Với ECS và Lambda có thể chuyển traffic dần (canary, linear) hoặc một lần.

#### Khi nào dùng, khi nào không

| Tình huống | Gợi ý |
|---|---|
| Nhiều EC2, muốn cập nhật theo lô, không sập | CodeDeploy in-place hoặc blue/green |
| ECS cần blue/green có chuyển traffic dần qua <mark>ALB</mark> | CodeDeploy là lựa chọn gốc |
| Lambda cần alias chuyển dần phiên bản | CodeDeploy |
| ECS chỉ cần rolling update đơn giản | Dùng luôn rolling của ECS là đủ |
| Chỉ một máy, thay đổi hiếm | Có thể thừa, script đơn giản là xong |

#### Chi phí
Triển khai lên **EC2 và on-premises** theo mô hình đã được AWS công bố là không tính phí riêng cho dịch vụ, bạn chỉ trả tiền tài nguyên bên dưới. Với **ECS và Lambda** cũng thường không phát sinh phí riêng cho CodeDeploy. Dù vậy, hãy kiểm tra trang giá hiện hành để chắc chắn, và nhớ blue/green nghĩa là tạm thời chạy **gấp đôi tài nguyên** trong lúc chuyển.

#### Lưu ý khi làm thật
- **Quên cài hoặc agent bị dừng** trên EC2: deployment treo hoặc báo lỗi không liên lạc được.
- **EC2 thiếu instance profile** có quyền đọc bundle từ S3.
- **Hook script lỗi** (thoát mã khác không) làm cả deployment thất bại. Viết script sao cho chạy lại nhiều lần vẫn an toàn.
- **Không có health check** thì CodeDeploy không biết bản mới hỏng. Gắn kiểm tra qua ALB hoặc alarm để rollback tự động.
- Blue/green mà thời gian chờ chuyển quá ngắn khiến request đang dở bị cắt.

#### Tóm tắt
- CodeDeploy tự động hoá việc đưa phiên bản mới lên EC2, ECS và Lambda.
- Điểm mạnh là chiến lược triển khai (in-place, blue/green, canary) và rollback tự động.
- Với EC2 cần agent và AppSpec; với ECS và Lambda thì cấu hình gọn hơn.
- Luôn kèm health check để rollback đúng lúc.

Bài tiếp theo: [CodePipeline](/aws-services-part-14/)
