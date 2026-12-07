---
layout: post
title:  "357. AWS cho backend developer (Bài 2: Tài khoản AWS an toàn, Free Tier và cảnh báo chi phí)."
date:   2026-12-07 09:10:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, IAM, Billing]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 2
---
[Bài trước]({{ site.baseurl }}/aws-backend-nhap-mon/) là phần khái niệm. Bài này làm việc đầu tiên trên AWS thật: tạo tài khoản, khoá chặt tài khoản gốc, tạo một user để làm việc hằng ngày, và đặt cảnh báo chi phí. Nghe như thủ tục, nhưng đây là bài quan trọng nhất của series: hai sự cố người mới hay gặp nhất là **lộ tài khoản** và **hoá đơn bất ngờ**, và cả hai đều chặn được trong 30 phút đầu.

> **Trong bài này**
> - Bạn sẽ làm được: tài khoản AWS có root bật MFA, một user quản trị đăng nhập qua IAM Identity Center, budget gửi email khi chi phí sắp vượt mức, và biết cách tìm tài nguyên quên xoá.
> - Lab: 30–45 phút, làm trên console. Chi phí: 0 đồng.
> - Đề thi: CLF-C02 D2 (root user, MFA, IAM Identity Center), D4 (Budgets, Cost Explorer, Pricing Calculator, Free Tier). SAA-C03 D4 (theo dõi chi phí).

#### Free Tier bây giờ ra sao

Nhiều bài viết cũ nói "AWS miễn phí 12 tháng". Chính sách đó áp dụng cho tài khoản tạo trước ngày 15/7/2025. Tài khoản mới tạo sau ngày này đi theo cách khác:

- Khi đăng ký, bạn nhận **credit** (tiền ảo) để dùng thử, và nhận thêm credit khi hoàn thành một số hoạt động khám phá service (tạo budget là một trong số đó, ta sẽ làm ngay trong bài này). Credit có hạn dùng, xem trong trang Billing.
- Bạn chọn một trong hai **gói tài khoản**:
  - **Free plan**: không bị tính tiền ngoài credit. Gói kết thúc sau **6 tháng** hoặc khi **hết credit**, tuỳ cái nào tới trước; khi đó bạn phải nâng lên Paid plan nếu muốn dùng tiếp, nếu không tài khoản bị đóng và tài nguyên bị xoá sau một thời gian chờ. Gói Free cũng giới hạn một số service và tính năng.
  - **Paid plan**: dùng mọi service, credit vẫn được trừ trước, phần vượt thì trả bằng thẻ.
- Một số service có **mức miễn phí hằng tháng không hết hạn** (always free), ví dụ một lượng request Lambda, dung lượng DynamoDB, request SQS và SNS mỗi tháng. Lab của series cố gắng nằm trong các mức này.

Với người học, **Free plan** là lựa chọn an toàn nhất: không thể bị trừ tiền thẻ. Điều kiện chi tiết thay đổi theo thời gian, hãy đọc trang [AWS Free Tier](https://aws.amazon.com/free/) lúc đăng ký. Dù chọn gói nào, phần budget bên dưới vẫn nên làm: thói quen này theo bạn sang tài khoản công ty, nơi không có Free plan nào bảo vệ.

#### Root user và vì sao không dùng nó hằng ngày

Email và mật khẩu bạn dùng để đăng ký chính là **root user**: danh tính có toàn quyền tuyệt đối với tài khoản, kể cả đóng tài khoản và đổi phương thức thanh toán. Không policy IAM nào giới hạn được root trong một tài khoản đứng riêng. Ai có mật khẩu root là chủ tài khoản.

Quy tắc với root:

- **Bật MFA ngay**. AWS hiện đã bắt buộc MFA cho root ở hầu hết tài khoản, nhưng đừng chờ bị nhắc. Dùng passkey, khoá bảo mật phần cứng hoặc app authenticator.
- **Không tạo access key cho root.** Access key của root bị lộ là mất cả tài khoản.
- **Không dùng root cho việc hằng ngày.** Tạo một user quản trị (phần dưới) và dùng user đó.
- Chỉ đăng nhập root cho vài việc chỉ root làm được: đổi email, mật khẩu root, đóng tài khoản, bật quyền xem Billing cho IAM, khôi phục khi lỡ khoá hết quyền IAM, bật MFA delete cho S3.

#### Đăng nhập hằng ngày bằng IAM Identity Center

Có hai cách tạo danh tính cho người:

| | IAM user | IAM Identity Center user |
|---|---|---|
| Đăng nhập | Mật khẩu riêng cho từng tài khoản AWS | Một trang đăng nhập (access portal) cho mọi tài khoản AWS |
| Credential cho CLI | Access key dài hạn, phải tự xoay vòng | Credential tạm, tự hết hạn (bài 3) |
| Quyền | Gắn policy trực tiếp hoặc qua group | Gắn **permission set** cho user trên từng tài khoản |
| AWS khuyến nghị cho người | Chỉ khi không có lựa chọn khác | Có |

Identity Center là cách AWS khuyến nghị cho con người, và nó giúp bài 3 không cần access key nào. IAM user vẫn có trong đề thi và vẫn gặp ở hệ thống cũ, bài 4 sẽ nói kỹ.

#### Lab: thiết lập tài khoản

Các bước dưới làm trên console. Giao diện AWS thay đổi thường xuyên nên tên nút có thể khác đôi chút; hãy tìm theo ý nghĩa.

**Bước 1: Đăng ký**

1. Vào trang đăng ký AWS, nhập email, tên tài khoản (ví dụ <mark>thach-lab</mark>).
2. Làm theo các bước xác minh trên màn hình (email, số điện thoại, phương thức thanh toán nếu được hỏi).
3. Chọn **Free plan** khi được hỏi gói tài khoản.

Dùng một email riêng cho tài khoản AWS (hoặc dạng <mark>ten+aws@gmail.com</mark> nếu nhà cung cấp email hỗ trợ), vì đây là chìa khoá khôi phục root.

**Bước 2: Bật MFA cho root**

1. Đăng nhập bằng root, mở menu tên tài khoản góc trên phải, chọn **Security credentials**.
2. Ở mục **Multi-factor authentication (MFA)**, chọn **Assign MFA device**, chọn passkey/security key hoặc authenticator app, làm theo hướng dẫn.
3. Kiểm tra: đăng xuất, đăng nhập lại bằng root, phải được hỏi mã MFA.

Nên đăng ký **hai** thiết bị MFA (ví dụ app trên điện thoại và một passkey), mất một cái vẫn còn cái kia.

**Bước 3: Cho phép user IAM xem chi phí**

Mặc định chỉ root xem được trang Billing, kể cả user có quyền Administrator. Vẫn bằng root:

1. Mở trang **Account**, tìm mục **IAM user and role access to Billing information**, bấm **Edit**, tick **Activate IAM Access**, lưu.
2. Trong **Billing and Cost Management → Billing preferences**, bật **Receive Free Tier usage alerts** (email khi sắp hết mức miễn phí) và **Receive CloudWatch billing alerts**.
3. (Nên làm) Trong **Account → Alternate contacts**, điền liên hệ cho mục Billing và Security, để email cảnh báo bảo mật không chỉ tới một hộp thư.

**Bước 4: Tạo user quản trị trong IAM Identity Center**

1. Chọn Region **Asia Pacific (Singapore)** ở góc trên phải. Identity Center gắn với Region bạn bật nó.
2. Mở **IAM Identity Center**, bấm **Enable**. Nếu được hỏi tạo **organization** thì đồng ý: Identity Center dùng AWS Organizations, tài khoản hiện tại thành tài khoản quản lý (management account).
3. **Users → Add user**: username <mark>thach</mark>, email của bạn. Chọn gửi email mời đặt mật khẩu.
4. **Permission sets → Create permission set → Predefined → AdministratorAccess**. Đặt session duration (ví dụ 4 giờ).
5. **AWS accounts**, tick tài khoản của bạn, **Assign users or groups**, chọn user <mark>thach</mark> và permission set <mark>AdministratorAccess</mark>.
6. Trang **Settings** (hoặc **Dashboard**) có **AWS access portal URL** dạng <mark>https://d-xxxxxxxxxx.awsapps.com/start</mark>. Lưu lại, bài 3 cần đến.
7. Mở email mời, đặt mật khẩu, đăng ký MFA cho user này.

Kiểm tra: mở access portal URL, đăng nhập bằng <mark>thach</mark>, thấy tài khoản AWS với vai trò <mark>AdministratorAccess</mark>, bấm vào là vào console. Góc trên phải hiển thị dạng <mark>AWSReservedSSO_AdministratorAccess_.../thach</mark>: bạn đang dùng một **role**, không phải root.

Từ đây trở đi, **đăng xuất root** và chỉ dùng user này.

**Bước 5: Đặt budget**

Đăng nhập bằng user <mark>thach</mark>, mở **Billing and Cost Management → Budgets → Create budget**:

1. Chọn template **Zero spend budget**: email cho bạn ngay khi chi phí vượt 0,01 USD, tức là khi có bất kỳ thứ gì bắt đầu tính tiền ngoài Free Tier. Rất hợp với tài khoản học.
2. Tạo thêm một budget **Monthly cost budget**, ví dụ 5 USD, nhận email khi **chi phí thực tế vượt 80%** và khi **chi phí dự báo vượt 100%**.

Cảnh báo "dự báo" (forecasted) báo trước khi tiền thật sự vượt, ví dụ ngày 10 trong tháng mà tốc độ tiêu đã đủ để cuối tháng vượt 5 USD.

Kiểm tra: trang Budgets hiện hai budget, trạng thái OK. Dữ liệu chi phí cập nhật vài lần mỗi ngày, không theo thời gian thực: budget là lưới an toàn, không thay được việc dọn tài nguyên ngay sau lab.

Sau khi có CLI ở bài 3, budget thứ hai tạo được bằng lệnh. Lưu hai file:

```bash
cat > budget.json <<'EOF'
{
  "BudgetName": "lab-monthly-5usd",
  "BudgetLimit": {"Amount": "5", "Unit": "USD"},
  "TimeUnit": "MONTHLY",
  "BudgetType": "COST"
}
EOF

cat > notifications.json <<'EOF'
[
  {
    "Notification": {"NotificationType": "ACTUAL", "ComparisonOperator": "GREATER_THAN", "Threshold": 80, "ThresholdType": "PERCENTAGE"},
    "Subscribers": [{"SubscriptionType": "EMAIL", "Address": "ban@example.com"}]
  },
  {
    "Notification": {"NotificationType": "FORECASTED", "ComparisonOperator": "GREATER_THAN", "Threshold": 100, "ThresholdType": "PERCENTAGE"},
    "Subscribers": [{"SubscriptionType": "EMAIL", "Address": "ban@example.com"}]
  }
]
EOF
```

Rồi tạo và kiểm tra (đổi <mark>ban@example.com</mark> thành email của bạn):

```bash
ACCOUNT_ID=$(aws sts get-caller-identity --query Account --output text)
aws budgets create-budget --account-id $ACCOUNT_ID \
  --budget file://budget.json \
  --notifications-with-subscribers file://notifications.json
aws budgets describe-budgets --account-id $ACCOUNT_ID \
  --query "Budgets[].[BudgetName,BudgetLimit.Amount,TimeUnit]" --output table
```

Lệnh đầu không in gì nếu thành công. Lệnh sau in một bảng có tên budget <mark>lab-monthly-5usd</mark>, hạn mức 5 và chu kỳ <mark>MONTHLY</mark>.

#### Thói quen dọn tài nguyên

Từ bài 6 trở đi, lab sẽ tạo những thứ tính tiền theo giờ. Ba thói quen giúp bạn không bỏ sót:

1. **Gắn tag cho mọi thứ tạo trong lab**: <mark>Project=aws-lab</mark>. Các lab trong series đều gắn tag này. Khi cần, liệt kê mọi tài nguyên có tag trong một Region:

   ```bash
   aws resourcegroupstaggingapi get-resources \
     --tag-filters Key=Project,Values=aws-lab \
     --query "ResourceTagMappingList[].ResourceARN" --output text
   ```

   Lệnh trả về danh sách ARN, rỗng nghĩa là Region đó đã sạch tài nguyên có tag.

2. **Xem hoá đơn theo service và Region**: **Billing and Cost Management → Bills** liệt kê chi phí tháng này theo từng service, mở ra thấy từng Region. Một dòng lạ ở Region bạn không dùng là dấu hiệu quên tài nguyên, hoặc tệ hơn là tài khoản bị lộ.
3. **Dọn ngay sau lab**, theo đúng phần "Dọn tài nguyên" của từng bài, rồi chạy lại lệnh ở mục 1 để chắc chắn.

Lab của bài này không tạo gì tính tiền. Budget, Identity Center, MFA đều giữ lại để dùng cho cả series.

#### Lỗi hay gặp

- **Tạo tài nguyên rồi không thấy đâu**: console đang chọn Region khác. Kiểm tra góc trên phải trước khi hoảng.
- **User Administrator vẫn bị "Access denied" ở trang Billing**: chưa làm bước 3 (Activate IAM Access) bằng root.
- **Không nhận email budget**: email gõ sai, hoặc rơi vào thư rác. Budget không gửi email xác nhận khi tạo.
- **Dùng root suốt vì "tiện"**: một lần lộ mật khẩu là mất tất cả, và không có log nào phân biệt được bạn với kẻ tấn công.
- **Để lộ access key lên GitHub**: bot quét GitHub liên tục để tìm key AWS và dùng nó dựng máy đào coin trong vài phút. Bài 3 cho cách làm việc không cần access key dài hạn.

#### Góc ôn thi

| Đề hỏi | Đáp án thường là |
|---|---|
| Bảo vệ root user | Bật MFA, không tạo access key, không dùng cho việc hằng ngày |
| Đăng nhập một lần cho nhiều tài khoản AWS, gắn với danh bạ công ty | IAM Identity Center |
| Nhận cảnh báo khi chi phí (thực tế hoặc **dự báo**) vượt ngưỡng | AWS Budgets |
| Xem, phân tích chi phí đã tiêu theo service, theo thời gian | Cost Explorer |
| Ước tính chi phí **trước khi** triển khai | AWS Pricing Calculator |
| Dữ liệu chi phí chi tiết nhất, xuất ra S3 để phân tích | Cost and Usage Report (Data Exports) |
| Gộp hoá đơn của nhiều tài khoản, chia sẻ mức giảm giá theo khối lượng | AWS Organizations, consolidated billing |
| Cảnh báo chi phí bằng CloudWatch alarm | Billing metric, chỉ có ở us-east-1, phải bật "Receive CloudWatch billing alerts" |

#### Câu hỏi ôn tập

**1.** Một công ty mới tạo tài khoản AWS. Theo best practice, việc nào nên làm với root user? (chọn 2)

- A. Bật MFA
- B. Tạo access key cho root để chạy script tự động
- C. Dùng root cho công việc quản trị hằng ngày
- D. Tạo danh tính riêng để làm việc hằng ngày và cất root đi
- E. Chia sẻ mật khẩu root cho cả nhóm vận hành

<details markdown="1">
<summary>Đáp án</summary>

**A và D.** Root chỉ dùng cho vài việc chỉ root làm được. B, C, E đều làm tăng rủi ro lộ toàn quyền tài khoản.
</details>

**2.** Team muốn nhận email khi chi phí tháng này **dự kiến** vượt 1.000 USD, trước khi nó thực sự vượt. Dùng gì?

- A. Cost Explorer
- B. AWS Budgets với ngưỡng forecasted
- C. AWS Pricing Calculator
- D. AWS Trusted Advisor

<details markdown="1">
<summary>Đáp án</summary>

**B.** Budgets hỗ trợ cảnh báo theo chi phí dự báo. Cost Explorer để phân tích và có dự báo, nhưng không gửi cảnh báo theo ngưỡng; Pricing Calculator ước tính trước khi triển khai; Trusted Advisor đưa khuyến nghị.
</details>

**3.** Một developer cần ước tính chi phí hằng tháng của một kiến trúc **chưa được triển khai** gồm EC2, RDS và ALB. Công cụ nào phù hợp nhất?

- A. AWS Pricing Calculator
- B. Cost Explorer
- C. AWS Budgets
- D. Cost and Usage Report

<details markdown="1">
<summary>Đáp án</summary>

**A.** Ba công cụ còn lại làm việc với chi phí đã phát sinh, mà kiến trúc này chưa chạy.
</details>

**4.** Công ty có 20 tài khoản AWS và muốn nhân viên đăng nhập bằng tài khoản công ty, một trang duy nhất, quyền khác nhau trên từng tài khoản. Giải pháp nào ít công vận hành nhất?

- A. Tạo IAM user trong từng tài khoản
- B. Dùng chung root user của từng tài khoản
- C. IAM Identity Center với permission set
- D. Tạo access key và gửi cho từng nhân viên

<details markdown="1">
<summary>Đáp án</summary>

**C.** Identity Center quản lý người dùng tập trung, kết nối được với danh bạ công ty, gán quyền theo permission set trên từng tài khoản. A khả thi nhưng nhân 20 lần công quản lý.
</details>

#### Tóm tắt

- Free Tier mới (từ 15/7/2025): credit khi đăng ký, Free plan tối đa 6 tháng, một số service có mức miễn phí hằng tháng không hết hạn.
- Root: bật MFA, không access key, cất đi. Làm việc hằng ngày bằng user của IAM Identity Center.
- Đặt Zero spend budget và một budget theo tháng có cảnh báo dự báo trước khi làm lab đầu tiên.
- Gắn tag <mark>Project=aws-lab</mark> và dọn tài nguyên ngay sau mỗi lab.
- Bài tiếp theo: cài AWS CLI, đăng nhập bằng user vừa tạo và gọi API AWS đầu tiên từ code.
