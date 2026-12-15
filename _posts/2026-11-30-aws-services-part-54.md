---
layout: post
title:  "383. AWS cho backend developer (Bài 54: Ôn SAA-C03 phần 2: 30 câu hỏi tình huống có giải thích)."
date:   2026-11-30 16:50:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, SAA-C03, Certification, Exam]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 54
---
Bài cuối của series là 30 câu hỏi theo đúng dạng của đề SAA-C03: một tình huống, bốn đáp án, chọn một (hoặc chọn hai khi đề nói rõ). Số câu mỗi phần xấp xỉ tỉ trọng của bốn domain: bảo mật 9 câu, khả năng phục hồi 8 câu, hiệu năng 7 câu, chi phí 6 câu.

Cách dùng bài này: đọc câu hỏi, tự chọn đáp án và ghi lại lý do **trước khi** mở phần giải thích. Phần giải thích nói vì sao đáp án đúng và vì sao từng đáp án còn lại sai, vì trong đề thật, loại được đáp án sai cũng quan trọng như biết đáp án đúng. Mỗi câu ghi bài trong series có kiến thức liên quan.

> **Trong bài này**
> - **Bạn sẽ làm được:** luyện đọc ràng buộc trong đề, loại đáp án sai, và tự đánh giá phần nào cần ôn lại.
> - **Thời gian:** khoảng 60 phút (đề thật cho khoảng 2 phút mỗi câu), cộng thời gian đọc giải thích.
> - **Chi phí:** không. Bài không có lab.
> - **Cần có:** Bài 53 (bản đồ từ khoá và các cặp dễ nhầm).
> - **Đề thi SAA-C03:** câu hỏi dưới đây do tôi viết theo dạng đề, không phải câu hỏi lấy từ đề thật.

#### 1. Thiết kế kiến trúc bảo mật

**1.** Một app chạy trên EC2 cần đọc object trong một bucket S3 của cùng tài khoản. Cách an toàn nhất để cấp quyền?

- A. Tạo IAM user, lưu access key trong file cấu hình của app.
- B. Tạo IAM role có quyền `s3:GetObject` trên bucket, gắn vào instance qua instance profile.
- C. Bật public read cho bucket và giới hạn bằng security group.
- D. Lưu access key trong Parameter Store dạng SecureString, app đọc khi khởi động.

<details markdown="1"><summary>Đáp án: B</summary>
Role gắn vào instance cho app credential tạm thời, tự xoay vòng, không có bí mật nào phải lưu (Bài 6, 13). A và D vẫn dùng access key dài hạn, chỉ khác nơi lưu; lộ key là lộ quyền tới khi có người phát hiện. C sai hoàn toàn: security group không áp lên S3, và bucket public thì ai cũng đọc được.
</details>

**2.** Một công ty có 40 tài khoản AWS trong Organizations. Họ muốn chắc rằng không ai trong các tài khoản workload, kể cả admin, tắt được GuardDuty. Cách làm nào ít vận hành nhất?

- A. Gỡ quyền `guardduty:*` khỏi mọi IAM policy trong 40 tài khoản.
- B. Gắn SCP deny `guardduty:DeleteDetector` và `guardduty:DisassociateFromAdministratorAccount` vào OU chứa các tài khoản workload.
- C. Tạo AWS Config rule báo khi GuardDuty bị tắt.
- D. Dùng permission boundary cho mọi role admin.

<details markdown="1"><summary>Đáp án: B</summary>
SCP áp lên mọi principal của mọi tài khoản trong OU, kể cả root user của tài khoản đó, và admin tài khoản con không gỡ được (Bài 50). A phải làm và giữ đúng ở 40 tài khoản, và admin vẫn tự thêm lại quyền được. C chỉ phát hiện sau khi đã tắt. D phải gắn cho từng role, và admin có quyền IAM có thể tạo role mới không có boundary.
</details>

**3.** Một bucket S3 chứa file hoá đơn. Chỉ distribution CloudFront của công ty được đọc bucket; người dùng không được truy cập thẳng URL của S3. Làm thế nào?

- A. Bật S3 static website hosting và đặt CloudFront trước.
- B. Dùng Origin Access Control (OAC), bucket policy chỉ cho phép service principal CloudFront với điều kiện `aws:SourceArn` là ARN của distribution, giữ Block Public Access.
- C. Bucket policy cho phép mọi request có header `Referer` là domain của công ty.
- D. Dùng presigned URL thời hạn 7 ngày cho mọi file.

<details markdown="1"><summary>Đáp án: B</summary>
OAC ký request từ CloudFront tới S3; bucket policy chỉ chấp nhận đúng distribution đó, bucket vẫn private (Bài 26). A cần bucket public vì website endpoint không hỗ trợ OAC. C dễ giả mạo: header `Referer` do client tự đặt. D không chặn truy cập thẳng S3 và phải tạo lại URL liên tục.
</details>

**4.** Một app Lambda cần mật khẩu database RDS. Đội bảo mật yêu cầu mật khẩu tự đổi mỗi 30 ngày mà không phải deploy lại. Chọn gì?

- A. Biến môi trường của Lambda, mã hoá bằng KMS.
- B. Secrets Manager với rotation tự động, Lambda đọc secret lúc chạy (có cache).
- C. Parameter Store SecureString, một cron job đổi giá trị mỗi 30 ngày.
- D. Lưu mật khẩu trong file trong package của function.

<details markdown="1"><summary>Đáp án: B</summary>
Secrets Manager có rotation sẵn cho RDS, đổi mật khẩu trên cả database lẫn secret (Bài 34); app đọc secret khi chạy nên không phải deploy lại. A và D phải deploy lại mỗi lần đổi. C làm được nhưng phải tự viết và tự vận hành việc đổi mật khẩu trên database, nhiều việc hơn B.
</details>

**5.** Người dùng di động của một app cần upload ảnh thẳng lên S3 mà không đi qua backend, và mỗi người chỉ được ghi vào thư mục của mình. Chọn gì?

- A. Cognito user pool để đăng nhập, Cognito identity pool đổi token lấy credential tạm thời, IAM policy dùng biến `${cognito-identity.amazonaws.com:sub}` trong đường dẫn.
- B. Nhúng access key của một IAM user vào app.
- C. Bucket public write, đặt tên file ngẫu nhiên.
- D. Cognito user pool và gửi ID token thẳng tới S3.

<details markdown="1"><summary>Đáp án: A</summary>
Identity pool đổi danh tính đã xác thực lấy credential AWS tạm thời; policy với biến danh tính giới hạn mỗi người vào prefix của mình (Bài 36). B lộ key cho mọi người cài app. C cho bất kỳ ai ghi đè, chèn file. D sai vì S3 không nhận token của user pool; chỉ API Gateway, ALB mới kiểm tra được JWT đó. Một cách khác cũng đúng là backend tạo presigned URL (Bài 24), nhưng câu hỏi yêu cầu không qua backend.
</details>

**6.** Instance trong private subnet gọi Secrets Manager và SQS. Quy định cấm traffic tới dịch vụ AWS đi ra Internet, kể cả qua NAT. Cần gì?

- A. Gateway endpoint cho Secrets Manager và SQS.
- B. Interface endpoint (PrivateLink) cho Secrets Manager và SQS, bật private DNS.
- C. Đặt instance vào public subnet với security group chặn inbound.
- D. Direct Connect tới Region.

<details markdown="1"><summary>Đáp án: B</summary>
Interface endpoint tạo ENI có IP private trong subnet; với private DNS, tên `secretsmanager.<region>.amazonaws.com` trỏ về IP đó, app không phải sửa gì (Bài 9). A sai vì gateway endpoint chỉ có cho S3 và DynamoDB. C vẫn đi qua Internet. D là kết nối từ on-premises, không liên quan tới traffic trong VPC.
</details>

**7.** Một API công khai đặt sau ALB bị tấn công SQL injection và một IP gửi hàng nghìn request mỗi phút. Giải pháp managed nào?

- A. Network ACL chặn IP đó.
- B. AWS WAF gắn vào ALB với managed rule SQL injection và rate-based rule.
- C. Shield Standard.
- D. GuardDuty.

<details markdown="1"><summary>Đáp án: B</summary>
WAF kiểm tra nội dung request tầng 7 (SQL injection) và giới hạn số request theo IP (Bài 37). A chặn được một IP nhưng không hiểu SQL injection, và kẻ tấn công đổi IP thì phải sửa tay. C chống DDoS tầng 3, 4, không đọc nội dung HTTP. D phát hiện mối đe doạ trong tài khoản, không chặn request.
</details>

**8.** Công ty muốn mã hoá dữ liệu trong S3, EBS, RDS bằng key do mình kiểm soát, xem được ai dùng key, và có thể vô hiệu hoá key để chặn mọi truy cập dữ liệu. Chọn gì?

- A. SSE-S3.
- B. KMS customer managed key, dùng cho cả ba dịch vụ; CloudTrail ghi mọi lần dùng key.
- C. Mã hoá phía client bằng key lưu trong code.
- D. AWS managed key (`aws/s3`, `aws/ebs`).

<details markdown="1"><summary>Đáp án: B</summary>
Customer managed key cho bạn toàn quyền với key policy, xoay vòng, vô hiệu hoá, và mọi lần dùng key đều có trong CloudTrail (Bài 35). A và D do AWS quản lý, bạn không sửa key policy hay vô hiệu hoá được. C đưa key vào code, lộ code là lộ key.
</details>

**9.** Đội kiểm toán cần biết ai đã xoá một bảng DynamoDB vào tuần trước. Xem ở đâu?

- A. CloudWatch Logs của bảng.
- B. CloudTrail event history, lọc theo event name `DeleteTable`.
- C. AWS Config timeline của bảng.
- D. VPC Flow Logs.

<details markdown="1"><summary>Đáp án: B</summary>
CloudTrail ghi mọi lời gọi API quản lý, kể cả ai gọi, từ IP nào, lúc nào; event history giữ 90 ngày mà không cần cấu hình (Bài 37). C cho thấy cấu hình bảng thay đổi theo thời gian, nhưng câu hỏi "ai" là của CloudTrail. A không có log quản lý của bảng. D chỉ có thông tin IP, cổng, không có API.
</details>

#### 2. Thiết kế kiến trúc có khả năng phục hồi

**10.** Một web app chạy trên hai instance EC2 trong cùng một AZ, sau một ALB. Làm sao để app vẫn chạy khi cả AZ đó gặp sự cố?

- A. Đổi sang instance lớn hơn.
- B. Tạo Auto Scaling group trải trên ít nhất hai AZ, ALB bật cho các AZ đó, health check của ALB.
- C. Tạo AMI hằng ngày để khôi phục khi có sự cố.
- D. Thêm một Elastic IP cho mỗi instance.

<details markdown="1"><summary>Đáp án: B</summary>
ASG nhiều AZ thay máy hỏng và giữ đủ số máy; ALB chỉ gửi traffic tới target healthy (Bài 18). A không thay đổi việc mọi thứ nằm trong một AZ. C là backup, app vẫn ngừng tới khi có người khôi phục. D không liên quan tới sẵn sàng cao.
</details>

**11.** Một hệ thống đặt hàng nhận đơn qua API rồi gọi đồng bộ dịch vụ thanh toán. Khi dịch vụ thanh toán chậm, API timeout và mất đơn. Cách sửa tốt nhất?

- A. Tăng timeout của API lên 5 phút.
- B. API ghi đơn vào hàng đợi SQS rồi trả về ngay; worker đọc hàng đợi và gọi thanh toán, message lỗi nhiều lần vào DLQ.
- C. Chạy thêm instance cho dịch vụ thanh toán.
- D. Ghi đơn vào file log rồi xử lý cuối ngày.

<details markdown="1"><summary>Đáp án: B</summary>
Hàng đợi tách hai bên: API không phụ thuộc tốc độ của thanh toán, message nằm trong hàng đợi tới khi được xử lý xong, lỗi tạm thời được thử lại, lỗi lặp lại vào DLQ để xem xét (Bài 44). A làm người dùng chờ và vẫn mất đơn khi thanh toán sập. C giúp khi thiếu tài nguyên, không giúp khi thanh toán lỗi. D làm chậm đơn hàng tới cả ngày.
</details>

**12.** Database MySQL trên RDS phải chịu được mất một AZ với thời gian ngừng ngắn nhất, không sửa app. Chọn gì?

- A. Read replica ở AZ khác.
- B. Bật Multi-AZ.
- C. Snapshot mỗi giờ.
- D. Chuyển sang DynamoDB.

<details markdown="1"><summary>Đáp án: B</summary>
Multi-AZ giữ standby đồng bộ ở AZ khác; khi primary hỏng, RDS tự failover và endpoint DNS trỏ sang standby, app chỉ cần kết nối lại (Bài 29). A là bất đồng bộ, phải promote thủ công, có thể mất dữ liệu. C mất dữ liệu tới một giờ và khôi phục lâu. D phải viết lại app.
</details>

**13.** Một app toàn cầu dùng Aurora MySQL ở us-east-1. Cần RPO dưới 1 giây và RTO dưới 1 phút khi cả Region sập, đồng thời người dùng ở châu Âu đọc với độ trễ thấp. Chọn gì?

- A. Aurora Replica ở AZ khác của us-east-1.
- B. Aurora Global Database với secondary Region ở châu Âu.
- C. Snapshot Aurora copy sang châu Âu mỗi giờ.
- D. RDS MySQL read replica cross-Region.

<details markdown="1"><summary>Đáp án: B</summary>
Aurora Global Database chép dữ liệu ở tầng storage với độ trễ thường dưới 1 giây; secondary Region phục vụ đọc tại chỗ và được chuyển thành primary trong khoảng một phút (Bài 30). A không chịu được mất Region. C có RPO một giờ. D chép ở tầng engine, độ trễ và thời gian promote lớn hơn.
</details>

**14.** Một bảng DynamoDB bị một job lỗi ghi đè dữ liệu sai lúc 10:15. Phát hiện lúc 11:00. Bảng đã bật PITR. Làm thế nào để lấy lại dữ liệu đúng?

- A. Bật Global Tables và đọc từ replica.
- B. Khôi phục bằng PITR về 10:14 vào một bảng mới, kiểm tra, rồi chép dữ liệu đúng về bảng gốc (hoặc chuyển app sang bảng mới).
- C. Khôi phục PITR ghi đè lên bảng gốc.
- D. Dùng DynamoDB Streams để đọc lại các thay đổi của 3 ngày qua.

<details markdown="1"><summary>Đáp án: B</summary>
PITR khôi phục tới từng giây trong 35 ngày, luôn vào bảng mới (Bài 33, 51). A sai vì replica nhận luôn dữ liệu sai. C không làm được: DynamoDB không khôi phục ghi đè lên bảng đang có. D sai vì Streams chỉ giữ 24 giờ và không phải công cụ khôi phục.
</details>

**15.** Một công ty muốn chiến lược DR rẻ nhất cho app web ba tầng, chấp nhận RTO 12 giờ và RPO 4 giờ khi Region chính sập. Chọn gì?

- A. Multi-site active/active ở hai Region.
- B. Warm standby ở Region thứ hai.
- C. Backup and restore: AWS Backup chạy mỗi 4 giờ với copy action sang Region thứ hai; hạ tầng mô tả bằng IaC.
- D. Pilot light với Aurora Global Database.

<details markdown="1"><summary>Đáp án: C</summary>
RTO 12 giờ và RPO 4 giờ đủ rộng cho backup and restore, chiến lược rẻ nhất: chỉ trả tiền lưu bản copy, dựng lại hạ tầng bằng IaC khi cần (Bài 51). A, B, D đều đạt yêu cầu nhưng tốn tiền cho hạ tầng chạy sẵn.
</details>

**16.** Một website tĩnh trên S3 + CloudFront phải chuyển sang trang bảo trì ở một bucket khác khi origin chính lỗi, tự động. Chọn gì?

- A. Route 53 weighted routing 50/50.
- B. CloudFront origin group với origin chính và origin dự phòng, failover theo mã lỗi.
- C. S3 Cross-Region Replication.
- D. Lambda kiểm tra mỗi phút và sửa cấu hình CloudFront.

<details markdown="1"><summary>Đáp án: B</summary>
Origin group cho CloudFront tự gửi request sang origin phụ khi origin chính trả mã lỗi đã chọn (500, 502, 503, 504, 403, 404) hoặc không kết nối được (Bài 27). A chia đều traffic chứ không failover. C chỉ chép dữ liệu, không chuyển traffic. D tự viết, chậm, và cập nhật CloudFront mất vài phút.
</details>

**17.** Một job xử lý ảnh chạy trên nhiều instance đọc từ hàng đợi SQS. Thỉnh thoảng một instance chết giữa chừng và ảnh đang xử lý bị mất. Vì sao, và sửa thế nào?

- A. SQS xoá message ngay khi gửi đi; cần đổi sang SNS.
- B. Worker gọi `DeleteMessage` ngay sau khi nhận; cần chỉ xoá sau khi xử lý xong, và đặt visibility timeout dài hơn thời gian xử lý.
- C. Cần bật FIFO.
- D. Cần tăng retention lên 14 ngày.

<details markdown="1"><summary>Đáp án: B</summary>
Message chỉ bị ẩn trong visibility timeout; nếu worker chết trước khi xoá, message hiện lại cho worker khác (Bài 44). Mất ảnh nghĩa là worker xoá quá sớm. A sai: SQS không tự xoá khi gửi đi, SNS không lưu lại message. C và D không liên quan.
</details>

#### 3. Thiết kế kiến trúc hiệu năng cao

**18.** Một API đọc cùng một vài nghìn item DynamoDB rất nhiều lần, cần độ trễ đọc micro giây, sửa code ít nhất. Chọn gì?

- A. ElastiCache for Valkey, app tự viết logic cache.
- B. DAX đặt trước bảng.
- C. Tăng RCU của bảng.
- D. Global Tables.

<details markdown="1"><summary>Đáp án: B</summary>
DAX dùng cùng API với DynamoDB, chỉ đổi client và endpoint, cho độ trễ đọc micro giây với dữ liệu nóng (Bài 33). A cũng nhanh nhưng phải viết logic cache và đồng bộ khi ghi. C tăng throughput, không giảm độ trễ dưới mili giây. D dùng cho nhiều Region.
</details>

**19.** Người dùng ở châu Âu và Mỹ tải ảnh sản phẩm từ bucket S3 ở Singapore rất chậm. Ảnh ít khi đổi. Cách tốt nhất?

- A. S3 Transfer Acceleration.
- B. CloudFront trước bucket, cache ảnh ở edge.
- C. Chép bucket sang mọi Region bằng CRR và để app chọn bucket.
- D. Đổi sang S3 Express One Zone.

<details markdown="1"><summary>Đáp án: B</summary>
CloudFront cache ảnh tại edge gần người dùng; lần đọc sau không phải về Singapore (Bài 26). A tăng tốc upload và download qua mạng AWS nhưng không cache, mỗi lần vẫn đọc từ bucket. C tốn kém và phức tạp hơn nhiều. D là lớp lưu trữ độ trễ thấp trong một AZ, không giúp người dùng ở xa.
</details>

**20.** Một ứng dụng Lambda mở kết nối mới tới RDS PostgreSQL mỗi lần chạy. Khi tải tăng, database báo hết kết nối. Chọn gì?

- A. Tăng memory của Lambda.
- B. RDS Proxy giữa Lambda và database.
- C. Chuyển database sang instance lớn hơn.
- D. Giảm reserved concurrency của Lambda về 1.

<details markdown="1"><summary>Đáp án: B</summary>
RDS Proxy giữ một nhóm kết nối tới database và chia sẻ chúng cho rất nhiều lần gọi Lambda (Bài 42). A không liên quan. C tăng giới hạn kết nối một ít nhưng không giải quyết gốc rễ. D chặn được nhưng làm Lambda chỉ xử lý một request mỗi lúc.
</details>

**21.** Một ứng dụng nhận dữ liệu click từ hàng triệu người dùng, cần xử lý gần thời gian thực bởi ba hệ thống khác nhau (thống kê, gợi ý, lưu trữ), mỗi hệ thống đọc toàn bộ dữ liệu. Chọn gì?

- A. Một hàng đợi SQS cho cả ba hệ thống.
- B. Kinesis Data Streams, mỗi hệ thống là một consumer riêng.
- C. Ghi vào S3 rồi chạy Athena mỗi giờ.
- D. SNS gửi email cho mỗi click.

<details markdown="1"><summary>Đáp án: B</summary>
Kinesis giữ dữ liệu trong khoảng thời gian cấu hình, nhiều consumer đọc độc lập cùng một dữ liệu, thứ tự giữ theo shard (Bài 46). A sai vì mỗi message chỉ một consumer xử lý rồi xoá. C không phải gần thời gian thực. D vô lý.
</details>

**22.** Một ứng dụng HTTP cần định tuyến `/api/*` tới nhóm container A và `/admin/*` tới nhóm container B, dùng một tên miền. Chọn gì?

- A. NLB với hai target group.
- B. ALB với listener rule theo path.
- C. Hai Classic Load Balancer.
- D. Route 53 weighted routing.

<details markdown="1"><summary>Đáp án: B</summary>
ALB làm việc ở tầng 7 nên định tuyến theo path, host, header (Bài 17). A làm ở tầng 4, không đọc được path. C là thế hệ cũ, không có định tuyến theo path. D định tuyến ở DNS theo tỉ lệ, không theo path.
</details>

**23.** Một job phân tích chạy truy vấn SQL vài lần mỗi tuần trên log dạng Parquet trong S3, khoảng 2 TB. Muốn ít vận hành và trả tiền theo lần dùng. Chọn gì?

- A. Redshift provisioned cluster chạy liên tục.
- B. Athena với bảng trong Glue Data Catalog, dữ liệu chia partition theo ngày.
- C. EMR cluster chạy liên tục.
- D. Nạp log vào RDS MySQL.

<details markdown="1"><summary>Đáp án: B</summary>
Athena truy vấn thẳng file trên S3, không có hạ tầng, trả tiền theo lượng dữ liệu quét; Parquet và partition giảm lượng quét (Bài 46). A và C tốn tiền khi không dùng. D không hợp với 2 TB log phân tích.
</details>

**24.** Một app trên EC2 cần chia sẻ file cấu hình và ảnh upload giữa 6 instance Linux trong Auto Scaling group ở ba AZ. Chọn gì?

- A. EBS gp3 gắn vào từng instance.
- B. EFS mount vào mọi instance.
- C. Instance store.
- D. FSx for Windows File Server.

<details markdown="1"><summary>Đáp án: B</summary>
EFS là NFS dùng chung, mount được từ mọi AZ trong Region, tự tăng dung lượng (Bài 14). A và C là ổ riêng của từng máy. D dùng SMB cho Windows.
</details>

#### 4. Thiết kế kiến trúc tối ưu chi phí

**25.** Một công ty chạy 20 instance `m6i.large` 24/7 và có kế hoạch chuyển dần một phần sang Fargate trong năm tới. Muốn giảm chi phí nhiều nhất mà vẫn linh hoạt. Chọn gì?

- A. Standard Reserved Instances 3 năm cho `m6i.large`.
- B. Compute Savings Plans 1 năm.
- C. Spot Instances cho cả 20 máy.
- D. Dedicated Hosts.

<details markdown="1"><summary>Đáp án: B</summary>
Compute Savings Plans áp cho mọi họ instance, Region, và cả Fargate, Lambda, nên phần chuyển sang container vẫn được giảm giá (Bài 15). A gắn chặt vào loại instance, lãng phí khi chuyển sang Fargate. C rẻ nhưng bị thu hồi, không hợp với tải 24/7 cần ổn định. D đắt hơn, dùng cho yêu cầu license.
</details>

**26.** Log ứng dụng trong S3 được đọc nhiều trong 30 ngày đầu, hiếm khi đọc trong một năm sau đó (khi đọc phải có ngay), sau đó giữ thêm 6 năm cho kiểm toán và chỉ đọc khi có yêu cầu, chờ được 2 ngày. Cấu hình rẻ nhất?

- A. Giữ ở S3 Standard 7 năm.
- B. Lifecycle: Standard 30 ngày, chuyển sang Glacier Instant Retrieval, sau 1 năm chuyển sang Glacier Deep Archive, xoá sau 7 năm.
- C. Lifecycle: chuyển ngay sang Glacier Deep Archive.
- D. S3 One Zone-IA cho toàn bộ.

<details markdown="1"><summary>Đáp án: B</summary>
Mỗi giai đoạn dùng lớp rẻ nhất mà vẫn đúng yêu cầu đọc: Glacier Instant Retrieval cho dữ liệu hiếm đọc nhưng cần ngay, Deep Archive (lấy trong 12–48 giờ) cho giai đoạn kiểm toán (Bài 23, 25). A đắt nhất. C không đọc ngay được trong 30 ngày đầu. D mất dữ liệu khi AZ hỏng, không hợp cho log kiểm toán.
</details>

**27.** Instance trong private subnet tải hàng TB dữ liệu từ S3 mỗi ngày qua NAT Gateway, hoá đơn NAT rất cao. Cách giảm chi phí đơn giản nhất?

- A. Thêm NAT Gateway ở mỗi AZ.
- B. Gateway endpoint cho S3.
- C. Chuyển instance sang public subnet.
- D. Interface endpoint cho S3.

<details markdown="1"><summary>Đáp án: B</summary>
Gateway endpoint miễn phí, chỉ cần thêm route; traffic tới S3 không còn qua NAT nên không bị tính phí xử lý dữ liệu của NAT (Bài 9). A tăng chi phí. C làm giảm bảo mật. D cũng tránh NAT nhưng tính phí theo giờ và GB, đắt hơn B.
</details>

**28.** Một job render video chạy mỗi đêm, khoảng 4 giờ, chia được thành nhiều phần độc lập, chạy lại phần bị dừng được. Chi phí thấp nhất?

- A. On-Demand Instances.
- B. Spot Instances (Auto Scaling group hoặc AWS Batch với nhiều loại instance).
- C. Reserved Instances 1 năm.
- D. Lambda.

<details markdown="1"><summary>Đáp án: B</summary>
Việc chịu được ngắt quãng là trường hợp điển hình cho Spot, rẻ tới 90% (Bài 15); dùng nhiều loại instance giảm khả năng thiếu Spot. A đắt hơn nhiều. C trả tiền cả ngày cho việc chạy 4 giờ. D bị giới hạn 15 phút mỗi lần chạy và không hợp với render nặng.
</details>

**29.** Một API nội bộ có lượng request rất thất thường: gần như 0 vào ban đêm và cuối tuần, có lúc tăng đột biến. Hiện chạy trên 4 instance EC2 24/7. Cách giảm chi phí với ít vận hành nhất?

- A. Chuyển sang Lambda và API Gateway (hoặc Lambda function URL).
- B. Dùng instance lớn hơn và giảm số máy.
- C. Mua Reserved Instances cho 4 máy.
- D. Tắt máy bằng tay vào ban đêm.

<details markdown="1"><summary>Đáp án: A</summary>
Lambda tự scale theo request và về 0 khi không có request; chỉ trả tiền khi có việc (Bài 41, 43). B và C vẫn trả tiền khi không có tải. D tốn công và không xử lý được đột biến. Nếu không muốn sửa code, Auto Scaling group với scheduled scaling là bước trung gian, nhưng không về được 0.
</details>

**30.** Ban quản lý muốn được báo khi chi phí AWS dự kiến của tháng vượt 5.000 USD, và tự động ngăn tạo thêm EC2 trong một tài khoản sandbox khi vượt. Chọn gì?

- A. CloudWatch alarm trên metric `EstimatedCharges`.
- B. AWS Budgets với cảnh báo theo chi phí dự báo, và budget action gắn SCP hoặc IAM policy deny `ec2:RunInstances` cho tài khoản sandbox.
- C. Cost Explorer xem mỗi ngày.
- D. Trusted Advisor.

<details markdown="1"><summary>Đáp án: B</summary>
Budgets báo cả theo chi phí thật và dự báo; budget action tự áp policy hoặc dừng tài nguyên khi vượt ngưỡng (Bài 50). A chỉ báo theo chi phí thật đã phát sinh, không có dự báo, không tự hành động. C phải xem tay. D đưa khuyến nghị tối ưu, không theo dõi ngưỡng chi phí.
</details>

#### 5. Tự chấm điểm

Đếm số câu đúng của từng phần để biết cần ôn lại đâu:

| Phần | Số câu | Nếu sai từ 3 câu trở lên, đọc lại |
|---|---|---|
| Bảo mật | 9 | Bài 5–7 (IAM), 9–10 (endpoint, SG), 24 (bucket policy), 34–37 (bí mật, KMS, Cognito, các lớp bảo mật), 50 (SCP) |
| Khả năng phục hồi | 8 | Bài 18 (Auto Scaling), 29–30 (RDS, Aurora), 33 (PITR), 44 (SQS), 51 (DR) |
| Hiệu năng | 7 | Bài 14 (EBS, EFS), 17 (ALB), 26 (CloudFront), 33 (DAX), 42 (RDS Proxy), 46 (Kinesis, Athena) |
| Chi phí | 6 | Bài 9 (endpoint), 15 (Savings Plans, Spot), 23, 25 (lớp lưu trữ, lifecycle), 41 (Lambda), 50 (Budgets) |

Điểm đạt của đề thật là 720 trên thang 100–1000; đây là điểm quy đổi, không có nghĩa là đúng đúng 72% số câu. Nếu bạn đúng 24/30 câu trở lên và giải thích được vì sao các đáp án khác sai, bạn đang đi đúng hướng; luyện thêm với bộ đề chính thức trên AWS Skill Builder để quen văn phong tiếng Anh của đề.

#### 6. Kiểm tra

**Mức 1.** Làm lại 30 câu sau một tuần, không xem giải thích; câu nào vẫn sai thì đọc lại bài được ghi.

**Mức 2.** Với mỗi câu, đổi một ràng buộc (ví dụ câu 15 đổi RTO thành 10 phút) và tự tìm đáp án mới. Câu 15 khi đó thành warm standby hoặc multi-site.

**Mức 3.** Tự viết 5 câu hỏi theo dạng này cho những dịch vụ bạn hay nhầm nhất, kèm giải thích vì sao từng đáp án sai.

#### 7. Dọn tài nguyên

Bài không tạo tài nguyên nào. Nếu bạn làm lab theo series, kiểm tra lần cuối bằng Tag Editor hoặc lệnh `aws resourcegroupstaggingapi get-resources --tag-filters Key=Project,Values=aws-lab` ở mọi Region đã dùng, và xem Billing để chắc không còn khoản nào chạy.

#### Tóm tắt

- 30 câu chia theo bốn domain với tỉ trọng gần đúng của đề: bảo mật, khả năng phục hồi, hiệu năng, chi phí.
- Hầu hết câu có nhiều đáp án chạy được; đáp án đúng là đáp án thoả ràng buộc (ít vận hành, rẻ nhất, sẵn sàng cao, không sửa code) với ít việc thủ công nhất.
- Loại đáp án sai bằng một điểm khác biệt cụ thể: gateway endpoint chỉ có S3 và DynamoDB, SQS mỗi message một consumer, Multi-AZ không để đọc, Lambda tối đa 15 phút, replica chép cả lỗi.

#### Góc ôn thi SAA

| Đề nói | Nghĩ ngay tới |
|---|---|
| Đáp án dùng access key dài hạn | Gần như luôn sai khi có lựa chọn dùng role |
| Đáp án "tự viết script, cron job" khi có dịch vụ managed làm được | Thường sai với ràng buộc ít vận hành |
| Đáp án dùng dịch vụ không hỗ trợ việc đó (Multi-AZ cho DynamoDB, gateway endpoint cho SQS) | Loại ngay |
| Hai đáp án cùng đúng kỹ thuật | Chọn đáp án rẻ hơn hoặc ít vận hành hơn, theo ràng buộc của đề |

#### Câu hỏi ôn tập

**1.** Vì sao "dùng Global Tables" không phải đáp án cho tình huống dữ liệu DynamoDB bị ghi sai?

<details markdown="1"><summary>Đáp án</summary>
Global Tables chép mọi lần ghi sang các replica trong vài giây, kể cả lần ghi sai. Replica bảo vệ khỏi mất Region, không bảo vệ khỏi lỗi người hay lỗi phần mềm. Khôi phục dữ liệu đúng cần PITR hoặc backup (Bài 33, 51).
</details>

**2.** Đề hỏi "chi phí thấp nhất" cho một API tải ổn định 24/7 trong 3 năm. Lambda có phải đáp án không?

<details markdown="1"><summary>Đáp án</summary>
Thường không. Lambda rẻ khi tải thất thường hoặc thấp; với tải ổn định, liên tục, EC2 hoặc Fargate kèm Savings Plans 3 năm thường rẻ hơn đáng kể. Ràng buộc "ổn định 24/7, 3 năm" là dấu hiệu hướng tới cam kết sử dụng.
</details>

**3.** Một đáp án đề xuất "NACL chặn IP tấn công" và một đáp án đề xuất "WAF rate-based rule". Khi nào chọn NACL?

<details markdown="1"><summary>Đáp án</summary>
NACL hợp khi cần chặn một vài dải IP cố định ở mức subnet, với bất kỳ giao thức nào, và không có ALB, CloudFront hay API Gateway để gắn WAF. Khi tấn công ở tầng HTTP, IP thay đổi, hay cần đọc nội dung request, WAF là lựa chọn đúng. NACL còn giới hạn số rule, nên không hợp với danh sách IP dài.
</details>

**4.** Vì sao câu 13 không chọn "RDS MySQL read replica cross-Region" dù nó cũng chép dữ liệu sang Region khác?

<details markdown="1"><summary>Đáp án</summary>
Cả hai đều chép sang Region khác, nhưng yêu cầu RPO dưới 1 giây và RTO dưới 1 phút. Aurora Global Database chép ở tầng storage với độ trễ thường dưới 1 giây và có cơ chế chuyển vai được quản lý; read replica của RDS chép bất đồng bộ ở tầng engine, độ trễ có thể lớn hơn và promote mất nhiều thời gian hơn. Từ khoá "dưới 1 giây, dưới 1 phút" chỉ thẳng tới Aurora Global Database.
</details>

**5.** Sau khi làm xong 30 câu, bước tiếp theo để chuẩn bị thi là gì?

<details markdown="1"><summary>Đáp án</summary>
Làm bộ đề luyện tập chính thức (Official Practice Question Set, Official Practice Exam) trên AWS Skill Builder để quen văn phong tiếng Anh và độ dài câu hỏi; ghi lại những dịch vụ trả lời sai, đọc lại bài tương ứng trong series và FAQ của dịch vụ đó; làm lại lab của những bài bạn còn mơ hồ, vì đã tự tay cấu hình một lần thì rất khó quên.
</details>

Đây là bài cuối của series "AWS cho backend developer". Từ một tài khoản trống ở Bài 1, series đã đưa todo API qua EC2, Auto Scaling, container, serverless, tới một hệ thống có CI/CD, giám sát, backup và khôi phục. Cảm ơn bạn đã đọc tới đây, và chúc bạn thi tốt.
