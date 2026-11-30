---
layout: post
title:  "253. AWS service cơ bản (Bài 30: ElastiCache Redis – bộ nhớ đệm trong RAM)."
date:   2026-11-30 07:50:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, ElastiCache]
image: assets/images/post_253/aws-redis.png
series: aws-services
---
[Bài trước](/aws-services-part-29/) tôi nói về Aurora, cơ sở dữ liệu quan hệ do AWS quản lý. Bài này là một thứ nhẹ hơn nhưng cực hay gặp đi kèm với database: **ElastiCache**, dịch vụ chạy Redis (hoặc Memcached) trên AWS.

#### Là gì và giải quyết vấn đề gì
Trên VPS, bạn cài Redis bằng một lệnh, rồi tự lo: vá lỗi, theo dõi RAM, cấu hình replica, tự chuyển master khi máy chết. Khi có sự cố lúc 3 giờ sáng, người trực là bạn. <mark>ElastiCache</mark> làm đúng phần việc vận hành đó: AWS dựng node, cài engine, vá, giám sát và tự **failover** sang replica.

Vấn đề nó giải quyết: database chậm khi bị đọc đi đọc lại cùng dữ liệu. Đặt một lớp cache trong RAM ở giữa, kết quả truy vấn nóng trả về trong thời gian rất ngắn, database được nghỉ. Ngoài cache, Redis còn dùng cho session, hàng đợi nhẹ, bảng xếp hạng, rate limit.

#### Khái niệm cần nhớ
- **Engine**: <mark>Redis</mark> (hoặc bản tương thích như Valkey) có kiểu dữ liệu phong phú, lưu bền được, có replica. <mark>Memcached</mark> đơn giản hơn, chỉ key-value, không replica. Hầu hết trường hợp tôi chọn Redis.
- **Replication group**: một node primary nhận ghi, vài node replica nhận đọc. Bật <mark>Multi-AZ</mark> để replica nằm ở AZ khác và được đôn lên khi primary chết.
- **Cluster mode**: bật lên thì dữ liệu được chia thành nhiều **shard**, mỗi shard có primary và replica riêng. Dùng khi một node không chứa nổi dữ liệu hoặc không chịu nổi lượng ghi.
- **Subnet group**: danh sách subnet mà node được phép nằm. ElastiCache luôn chạy **bên trong VPC**, không có địa chỉ công khai.
- **Endpoint**: ứng dụng kết nối vào endpoint chính (ghi) hoặc endpoint đọc, không cần biết node nào đang là primary.

#### Khi nào dùng, khi nào không
| Tình huống | Nên dùng ElastiCache? |
|---|---|
| Cache kết quả truy vấn, trang render | Có |
| Lưu session dùng chung giữa nhiều server | Có |
| Bảng xếp hạng, đếm, rate limit | Có |
| Nguồn dữ liệu duy nhất, không thể mất | Không, hãy dùng database làm nguồn chính |
| Dữ liệu nhỏ, một server duy nhất | Thường chưa cần, cache ngay trong tiến trình app là đủ |
| Muốn trả tiền theo request, không muốn quản node | Cân nhắc phiên bản serverless hoặc DynamoDB |

Nguyên tắc của tôi: coi cache là thứ **có thể mất bất cứ lúc nào**. Nếu mất cache mà hệ thống hỏng thay vì chỉ chậm, thiết kế đang sai.

#### Chi phí
Mô hình truyền thống tính tiền theo **loại node, nhân số node, nhân số giờ chạy**, trả cả khi không ai dùng. Node càng nhiều RAM càng đắt, replica và Multi-AZ làm tăng số node nên tăng tiền. Ngoài ra có phí truyền dữ liệu giữa các AZ và phí backup vượt dung lượng miễn phí. Có thêm tuỳ chọn serverless tính theo dung lượng lưu và lượng xử lý, hợp với tải thất thường. Với môi trường dev, một node nhỏ là đủ.

#### Lưu ý khi làm thật
- **Không thể truy cập từ internet**. Muốn kết nối từ laptop, bạn phải đi qua bastion, VPN hoặc một máy trong VPC. Đừng cố mở nó ra công khai.
- Mở cổng bằng **security group** của app chứ không mở theo dải IP.
- Bật mã hoá khi truyền (<mark>in-transit encryption</mark>) và khi nghỉ (<mark>at-rest</mark>) ngay lúc tạo; sau này đổi khá phiền.
- Luôn đặt **TTL** cho key, và chọn chính sách <mark>eviction</mark> phù hợp, nếu không RAM đầy sẽ lỗi ghi hoặc đẩy dữ liệu quan trọng ra ngoài.
- Cache stampede: khi key nóng hết hạn, hàng loạt request đổ về database cùng lúc. Hãy rải TTL ngẫu nhiên hoặc khoá khi nạp lại.

#### Tóm tắt
- <mark>ElastiCache</mark> là Redis/Memcached được AWS vận hành, nằm trong VPC.
- Dùng làm cache, session, bảng xếp hạng; đừng coi là nơi lưu dữ liệu duy nhất.
- Bật Multi-AZ, mã hoá, đặt TTL, và chỉ cho phép truy cập qua security group.

Bài tiếp theo: [Route 53](/aws-services-part-31/)
