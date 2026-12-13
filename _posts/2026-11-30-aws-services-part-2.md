---
layout: post
title:  "225. AWS cho backend developer (Bài 2: Tài khoản an toàn và không bị hoá đơn bất ngờ)."
date:   2026-11-30 08:10:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, IAM, Billing]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 2
---
Hai sự cố người mới dùng AWS hay gặp nhất là **lộ tài khoản** và **hoá đơn bất ngờ**. Lộ tài khoản thường bắt đầu từ một access key bị commit lên GitHub: có những con bot quét GitHub liên tục, vài phút sau đã có người dùng key đó dựng hàng chục máy đào coin. Hoá đơn bất ngờ thì đến từ một NAT Gateway hay một database quên xoá, chạy cả tháng.

Cả hai đều chặn được trong buổi đầu tiên. Bài này làm ba việc: khoá tài khoản gốc, tạo một user an toàn để làm việc hằng ngày, và đặt cảnh báo chi phí.

> **Trong bài này**
> - Bạn sẽ làm được: root user có MFA; một user đăng nhập qua IAM Identity Center bằng mật khẩu + MFA, không có access key dài hạn nào; một budget gửi email khi chi phí sắp vượt 5 USD/tháng; biết cách tìm tài nguyên quên xoá ở mọi Region.
> - Lab: 30–45 phút, làm trên console. Chi phí: 0 đồng.
> - Đề thi SAA-C03: D1 (root user, MFA, quản lý danh tính), D4 (Budgets, Cost Explorer, theo dõi chi phí).

> **Thuật ngữ trong bài**
> - **Root user**: email và mật khẩu bạn dùng để đăng ký AWS. Có toàn quyền, không gì giới hạn được.
> - **MFA** (xác thực nhiều lớp): ngoài mật khẩu, phải có thêm mã từ điện thoại hoặc khoá bảo mật mới đăng nhập được.
> - **IAM Identity Center**: nơi quản lý người dùng đăng nhập vào AWS. Người dùng nhận quyền tạm thời, không có mật khẩu IAM hay access key dài hạn.
> - **Permission set**: một bộ quyền (ví dụ "toàn quyền quản trị") mà bạn gán cho user trên một tài khoản AWS.
> - **Access portal**: trang web riêng của bạn, nơi user đăng nhập rồi chọn tài khoản và quyền để vào console.
> - **Budget**: một ngưỡng chi phí. Khi chi phí thực tế hoặc dự báo vượt ngưỡng, AWS gửi email.

#### 1. Free Tier bây giờ hoạt động thế nào

Nhiều bài viết cũ nói "AWS miễn phí 12 tháng". Điều đó chỉ đúng với tài khoản tạo **trước ngày 15/7/2025**. Tài khoản tạo từ ngày đó trở đi đi theo cách khác:

- Khi đăng ký, bạn nhận **credit**, tức tiền dùng thử (hiện là 100 USD), và nhận thêm credit (tối đa 100 USD nữa) khi làm một số hoạt động khám phá service. Tạo budget là một trong các hoạt động đó, và ta sẽ làm ngay trong bài này.
- Bạn chọn một trong hai **gói**:
  - **Free plan**: không bao giờ bị trừ tiền thẻ. Gói kết thúc sau **6 tháng** hoặc khi **hết credit**, tuỳ điều nào đến trước. Khi đó bạn phải nâng lên Paid plan để dùng tiếp; nếu không, tài khoản bị đóng. Free plan cũng chặn một số service đắt.
  - **Paid plan**: dùng được mọi service. Credit vẫn được trừ trước, phần vượt thì trả bằng thẻ.
- Một số service có **mức miễn phí hằng tháng không hết hạn** (*always free*), ví dụ một lượng request Lambda, dung lượng DynamoDB, số alarm CloudWatch. Mức này áp dụng cho mọi tài khoản.

Với người tự học, **Free plan** là lựa chọn an toàn nhất. Điều kiện thay đổi theo thời gian, hãy đọc trang [AWS Free Tier](https://aws.amazon.com/free/) lúc bạn đăng ký.

Xem tình hình Free Tier của tài khoản ở **Billing and Cost Management → Free Tier**:

![Trang Free Tier: tóm tắt 22 ưu đãi đang dùng, 0 ưu đãi chạm giới hạn; bảng liệt kê từng service, giới hạn miễn phí và mức đã dùng, ví dụ CloudWatch 10 alarm miễn phí mỗi tháng]({{ site.baseurl }}/assets/images/post_225/console-16-free-tier.jpg)

Ảnh trên chụp từ tài khoản lab của series, một tài khoản cũ nên chỉ còn các mức *always free*. Cột **Current usage** cho biết bạn đã dùng bao nhiêu trong tháng. Nếu một dòng sắp chạm giới hạn, AWS cũng gửi email báo trước.

#### 2. Root user: khoá lại và cất đi

Email và mật khẩu bạn dùng để đăng ký là **root user**. Root có toàn quyền tuyệt đối: đổi phương thức thanh toán, đóng tài khoản, xoá mọi thứ. Trong một tài khoản đứng riêng, **không policy nào giới hạn được root**. Ai có mật khẩu root là chủ tài khoản.

Bốn quy tắc với root:

1. **Bật MFA ngay.** AWS hiện đã bắt buộc MFA cho root, nhưng hãy chủ động làm sớm.
2. **Không bao giờ tạo access key cho root.** Lộ access key root là mất cả tài khoản.
3. **Không dùng root cho việc hằng ngày.** Làm xong phần 3 của bài này, bạn sẽ không đăng nhập root nữa.
4. **Dùng một email riêng, khó đoán** cho root, ví dụ một alias kiểu `ten+aws-root@gmail.com`. Email này chính là "tên đăng nhập" của root.

**Bật MFA cho root** (phải đăng nhập bằng root, nên bài không có ảnh chụp):

1. Vào [console.aws.amazon.com](https://console.aws.amazon.com), chọn **Root user**, đăng nhập bằng email và mật khẩu.
2. Bấm tên tài khoản ở góc phải trên → **Security credentials**.
3. Ở mục **Multi-factor authentication (MFA)** → **Assign MFA device**.
4. Đặt tên thiết bị (ví dụ `root-iphone`), chọn loại:
   - **Passkey or security key**: Touch ID, Face ID, passkey trong trình quản lý mật khẩu, hoặc khoá USB như YubiKey. An toàn và tiện nhất.
   - **Authenticator app**: Google Authenticator, Authy, 1Password... quét mã QR rồi nhập hai mã liên tiếp.
5. Nên đăng ký **ít nhất hai thiết bị MFA** (AWS cho tối đa 8), để mất điện thoại không có nghĩa là mất tài khoản.

Ở cùng trang này, kiểm tra mục **Access keys**: phải trống. Rồi đăng xuất root.

Chỉ đăng nhập root khi cần làm những việc **chỉ root làm được**. Đề SAA hay hỏi danh sách này:

- Đổi email, mật khẩu, tên tài khoản; đóng tài khoản.
- Khôi phục quyền khi lỡ tay khoá hết mọi user quản trị.
- Bật quyền xem Billing cho IAM user/role (*IAM access to billing*).
- Bật **MFA Delete** cho S3 bucket.
- Sửa hoặc xoá một bucket policy lỡ chặn tất cả mọi người, kể cả admin.

#### 3. User làm việc hằng ngày: IAM Identity Center

Sau root, bạn cần một danh tính để làm việc hằng ngày. Có hai cách:

| Cách | Đăng nhập console | Dùng CLI | Rủi ro |
|---|---|---|---|
| **IAM user** + mật khẩu + access key | Mật khẩu IAM | Access key **dài hạn**, lưu trong file `~/.aws/credentials` | Key nằm mãi trên máy; lỡ commit lên Git là lộ |
| **IAM Identity Center** | Access portal + MFA | Credential **tạm thời**, tự hết hạn sau vài giờ | Không có key dài hạn nào để lộ |

AWS khuyên dùng **IAM Identity Center** cho con người. IAM user + access key chỉ nên dùng khi bất khả kháng, và Bài 5 sẽ nói kỹ hơn về IAM user. Phần này dùng Identity Center.

Identity Center có bốn khái niệm:

![Sơ đồ: user an.dev (có thể qua group) được gán permission set AdministratorAccess vào AWS account 111122223333; khi đăng nhập, access portal cấp credential tạm thời của role tương ứng]({{ site.baseurl }}/assets/images/post_225/identity-center.svg)

- **User**: một người, đăng nhập bằng username + mật khẩu + MFA.
- **Group**: nhóm user, để gán quyền cho cả nhóm một lần. Tuỳ chọn.
- **Permission set**: một bộ quyền, ví dụ `AdministratorAccess` hay `ReadOnlyAccess`, kèm thời hạn phiên đăng nhập.
- **Assignment** (gán): "user X được dùng permission set Y trên tài khoản Z". Khi bạn gán, AWS tự tạo một **IAM role** trong tài khoản Z. Đăng nhập xong, bạn thực chất đang mượn role đó trong vài giờ.

**Bước 3.1: Bật IAM Identity Center** (làm bằng root, chỉ một lần)

1. Mở service **IAM Identity Center**. Chọn Region trước: Identity Center chỉ sống ở một Region. Chọn `ap-southeast-1`.
2. Bấm **Enable**. Console hỏi bật kiểu nào. Chọn **Enable with AWS Organizations** (bật cùng AWS Organizations). AWS tạo một *organization* chứa tài khoản của bạn. Việc này miễn phí.

| Lựa chọn | Nghĩa là gì | Chọn gì |
|---|---|---|
| Organization instance | Identity Center quản lý quyền vào **các tài khoản AWS** trong organization | **Chọn mục này**. Chỉ kiểu này cho đăng nhập vào console và CLI |
| Account instance | Chỉ dùng cho **ứng dụng** của AWS (ví dụ Amazon Q), không cấp được quyền vào tài khoản AWS | Không dùng cho series |

Sau bước này, bạn vẫn đang đăng nhập bằng root. Ta tạo user mới để không phải dùng root nữa.

**Bước 3.2: Tạo user**

Vào **Users** → **Add user**. Màn hình đầu tiên có các ô sau (ảnh dùng user mẫu `an.dev`):

![Form Add user bước 1: Username an.dev, Password chọn "Send an email to this user with password setup instructions", Email an@example.com, Confirm email]({{ site.baseurl }}/assets/images/post_225/console-04-add-user-1.jpg)

![Form Add user, phần dưới: First name An, Last name Nguyen, Display name An Nguyen, các mục tuỳ chọn Contact methods, Job-related information, Address]({{ site.baseurl }}/assets/images/post_225/console-05-add-user-2.jpg)

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| **Username** | Tên đăng nhập vào access portal. **Không đổi được** sau khi tạo | Tên ngắn, ví dụ `an.dev` | Ở công ty, theo quy ước chung, thường là email công ty |
| **Password** → *Send an email...* | AWS gửi email chứa link để người dùng tự đặt mật khẩu | **Chọn mục này** | |
| **Password** → *Generate a one-time password* | Console hiện một mật khẩu dùng một lần, bạn tự gửi cho người dùng | | Khi người dùng không nhận được email, hoặc tạo user cho chính mình mà muốn làm ngay |
| **Email address** | Email nhận thư mời và mã xác minh | Email thật của bạn | |
| **First name, Last name** | Họ tên | Tuỳ | |
| **Display name** | Tên hiện trong danh sách user | Tự điền từ họ tên | |
| **Contact methods, Job-related information, Address** | Thông tin bổ sung: số điện thoại, phòng ban, mã nhân viên... | Bỏ trống | Khi đồng bộ với hệ thống nhân sự của công ty |

Bấm **Next**. Bước 2 cho thêm user vào group, có thể bỏ qua. Bước 3 là màn hình xem lại:

![Review and add user: Username an.dev, Email an@example.com, First name An, Last name Nguyen, Display name An Nguyen]({{ site.baseurl }}/assets/images/post_225/console-06-add-user-review.jpg)

Bấm **Add user**. Người dùng nhận email mời, bấm **Accept invitation**, đặt mật khẩu, và được yêu cầu đăng ký MFA ở lần đăng nhập đầu tiên. Danh sách user sau khi tạo:

![Danh sách Users có một user ở trạng thái Enabled, cột MFA devices hiện 1 device]({{ site.baseurl }}/assets/images/post_225/console-03-users.jpg)

Cột **MFA devices** cho biết user đã đăng ký MFA chưa. Mặc định, Identity Center bắt user đăng ký MFA ở lần đăng nhập đầu và hỏi MFA khi đăng nhập từ thiết bị lạ. Bạn xem và chỉnh ở **Settings → Authentication → Multi-factor authentication**. Với lab, giữ mặc định là đủ.

**Bước 3.3: Tạo permission set**

Vào **Permission sets** → **Create permission set**. Các tham số:

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| **Permission set type** → *Predefined* | Dùng một policy có sẵn của AWS: `AdministratorAccess`, `PowerUserAccess`, `ReadOnlyAccess`, `ViewOnlyAccess`, `Billing`... | **Predefined → AdministratorAccess** | |
| **Permission set type** → *Custom* | Tự chọn policy, hoặc viết policy JSON riêng | | Ở công ty: dev chỉ có quyền vào service họ cần (Bài 5 dạy cách đọc và viết policy) |
| **Name** | Tên permission set. Cũng là tên hiện trong access portal | Giữ `AdministratorAccess` | |
| **Description** | Mô tả | Tuỳ | |
| **Session duration** | Thời hạn phiên đăng nhập: từ **1 đến 12 giờ**. Hết hạn thì phải đăng nhập lại | **4 hours** | Ngắn hơn cho quyền mạnh ở production; dài hơn nếu ngày làm việc dài và quyền yếu |
| **Relay state** | URL mở ra ngay sau khi vào console, ví dụ trang EC2 | Bỏ trống | Khi muốn người dùng vào thẳng một service |
| **Tags** | Nhãn key=value | Bỏ trống | |

Đây là permission set mà tài khoản lab của series đang dùng, xem bằng AWS CLI (Bài 3 sẽ cài CLI). Tên là `ClaudeLab`, gắn policy `AdministratorAccess`, phiên 4 giờ:

```bash
aws sso-admin describe-permission-set --instance-arn arn:aws:sso:::instance/ssoins-1111111111111111 \
  --permission-set-arn arn:aws:sso:::permissionSet/ssoins-1111111111111111/ps-2222222222222222
aws sso-admin list-managed-policies-in-permission-set --instance-arn ... --permission-set-arn ...
```
```json
{
    "PermissionSet": {
        "Name": "ClaudeLab",
        "Description": "Lab cho series AWS, co guardrails",
        "SessionDuration": "PT4H"
    }
}
{
    "AttachedManagedPolicies": [
        {
            "Name": "AdministratorAccess",
            "Arn": "arn:aws:iam::aws:policy/AdministratorAccess"
        }
    ]
}
```

`PT4H` là cách viết thời lượng theo chuẩn ISO 8601: P (period), T (time), 4H (4 giờ).

**Bước 3.4: Gán user và permission set vào tài khoản**

1. Vào **AWS accounts**, tích chọn tài khoản của bạn, rồi bấm **Assign users or groups**.
2. Ở tab **Users**, tích chọn `an.dev`, rồi bấm **Next**.
3. Tích chọn permission set `AdministratorAccess`, bấm **Next**, rồi **Submit**.


AWS mất vài giây để tạo role trong tài khoản. Từ giờ, `an.dev` vào được tài khoản này với quyền quản trị.

**Bước 3.5: Đăng nhập bằng user mới**

Ở trang **Dashboard** của Identity Center, mục **Settings summary** có **AWS access portal URL**, dạng `https://d-xxxxxxxxxx.awsapps.com/start`. Bạn có thể đổi phần `d-xxxxxxxxxx` thành một tên dễ nhớ ở **Settings → Identity source → Customize**. **Lưu URL này vào bookmark**: từ nay bạn đăng nhập AWS qua đây, không qua trang đăng nhập root nữa.

Mở URL, đăng nhập `an.dev`, nhập mật khẩu và MFA. Access portal liệt kê các tài khoản bạn được vào. Bấm mũi tên cạnh tên tài khoản để thấy các permission set:

![AWS access portal: tab Accounts có một tài khoản, mở ra thấy permission set ClaudeLab và link Access keys]({{ site.baseurl }}/assets/images/post_225/console-01-access-portal.jpg)

- Bấm tên permission set (ở ảnh là `ClaudeLab`) để mở console.
- **Access keys** hiện credential **tạm thời** để dán vào terminal. Bài 3 có cách tốt hơn: `aws sso login`.

Vào console, nhìn góc phải trên:

![Thanh trên cùng của console: ô tìm kiếm, chọn Region đang là Asia Pacific (Singapore), góc phải là tên role và user (đã che)]({{ site.baseurl }}/assets/images/post_225/console-02-console-home.jpg)

- **Region** đang chọn (ở ảnh là *Asia Pacific (Singapore)*). Kiểm tra ô này mỗi khi tạo tài nguyên.
- Góc phải hiện `TênPermissionSet/tên-user` và số tài khoản. Nhờ đó bạn luôn biết mình đang đăng nhập bằng danh tính nào, ở tài khoản nào.

Từ đây trở đi, **mọi bài trong series đều đăng nhập bằng user này**, không dùng root.

#### 4. Budget: email báo trước khi hoá đơn kịp lớn

**Budget** là một ngưỡng chi phí do bạn đặt. AWS so chi phí thật với ngưỡng đó và gửi email khi vượt. Hai điều cần biết trước:

- **Budget không chặn chi phí.** Nó chỉ báo. Chi phí vẫn chạy cho đến khi bạn tự xoá tài nguyên. (Có tính năng *budget actions* để tự động làm vài việc khi vượt ngưỡng, nhưng không dùng trong lab.)
- **Dữ liệu chi phí có độ trễ.** AWS cập nhật vài lần mỗi ngày, nên email có thể đến sau vài giờ. Đừng coi budget là chuông báo tức thì.

Tạo budget không tốn tiền.

Mở **Billing and Cost Management → Budgets**:

![Trang Budgets có một budget tên alarm-money, Thresholds OK, Health status Healthy; nút Create budget]({{ site.baseurl }}/assets/images/post_225/console-07-budgets-list.jpg)

Bấm **Create budget**. Bước đầu tiên hỏi **Budget setup**:

- **Use a template (simplified)**: chọn một mẫu, điền 3 ô là xong. Nhanh nhất.
- **Customize (advanced)**: tự chỉnh mọi tham số.

**Cách nhanh: dùng template**

![Các template: AI cost budget, AI cost budget per group, Zero spend budget, Monthly cost budget (đang chọn), Daily Savings Plans coverage budget, Daily reservation utilization budget]({{ site.baseurl }}/assets/images/post_225/console-08-budget-templates.jpg)

Hai template hợp với người học:

| Template | Báo khi nào | Hợp khi |
|---|---|---|
| **Zero spend budget** | Chi phí vượt **0,01 USD**, tức vượt ra ngoài Free Tier | Bạn muốn biết ngay khi có bất kỳ khoản phí nào |
| **Monthly cost budget** | Chi phí thực tế đạt 85%, 100%, hoặc **dự báo** cuối tháng đạt 100% số tiền bạn đặt | Bạn chấp nhận tốn một ít mỗi tháng cho lab có phí (EC2, ALB, RDS...) |

Series này có vài lab tốn tiền lẻ, nên chọn **Monthly cost budget**:

![Template Monthly cost budget: Budget name aws-lab-monthly, budgeted amount 5.00 USD, Email recipients you@example.com; thông báo sẽ gửi khi chi phí thực tế đạt 85%, 100% và khi dự báo đạt 100%]({{ site.baseurl }}/assets/images/post_225/console-09-budget-monthly.jpg)

| Tham số | Nghĩa là gì | Chọn gì trong lab |
|---|---|---|
| **Budget name** | Tên budget, 1–100 ký tự | `aws-lab-monthly` |
| **Enter your budgeted amount ($)** | Số tiền mỗi tháng, đơn vị USD. Dòng *Last month's cost* cho biết tháng trước bạn đã tốn bao nhiêu | `5` |
| **Email recipients** | Tối đa 10 email, cách nhau bằng dấu phẩy | Email của bạn |

Bấm **Create budget** ở cuối trang. Chú ý: từ 30/9/2026, mỗi email mới thêm vào budget phải được **xác minh**. AWS gửi một email xác minh, bạn bấm link trong đó thì mới bắt đầu nhận cảnh báo. Trạng thái xác minh xem trong trang chi tiết của budget.

**Cách đầy đủ: Customize (advanced)**

Template che bớt nhiều tham số. Đi qua chế độ Customize một lần để hiểu budget thực sự có gì. Bước 1 chọn **loại budget**:

![Budget types: AI cost budget, Cost budget (đang chọn), Usage budget, Savings Plans budget, Reservation budget]({{ site.baseurl }}/assets/images/post_225/console-10-budget-types.jpg)

| Loại | Theo dõi | Dùng khi |
|---|---|---|
| **Cost budget** | Số tiền (USD) | **Phổ biến nhất**, dùng cho lab |
| **Usage budget** | Lượng dùng, ví dụ số giờ EC2, số GB S3 | Muốn giới hạn theo lượng dùng chứ không theo tiền |
| **Savings Plans / Reservation budget** | Mức sử dụng gói trả trước (Bài 15) | Công ty đã mua Savings Plans hoặc Reserved Instances và muốn chắc là dùng hết |
| **AI cost budget** | Chi phí cho các service AI | Dùng nhiều service AI |

Bước 2, **Set your budget**:

![Set budget amount: Period Monthly, Budget renewal type Recurring budget, Start month Dec 2026, Budgeting method Fixed, budgeted amount 5]({{ site.baseurl }}/assets/images/post_225/console-11-budget-amount.jpg)

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| **Period** | Chu kỳ tính: Daily, Monthly, Quarterly, Annually | **Monthly** | Daily khi muốn phát hiện nhanh một ngày tiêu bất thường |
| **Budget renewal type** → *Recurring* | Tự làm mới đầu mỗi chu kỳ, chạy mãi | **Recurring** | |
| **Budget renewal type** → *Expiring* | Dừng sau một tháng bạn chọn | | Budget cho một dự án có ngày kết thúc |
| **Start month** | Tháng bắt đầu | Tháng hiện tại | |
| **Budgeting method** → *Fixed* | Cùng một số tiền mọi chu kỳ | **Fixed** | |
| **Budgeting method** → *Planned* | Mỗi tháng một số tiền khác nhau | | Chi phí dự kiến tăng theo kế hoạch |
| **Budgeting method** → *Auto-adjusting* | AWS tự tính ngưỡng từ chi phí các tháng trước | | Không biết nên đặt bao nhiêu, muốn bắt bất thường so với bình thường |
| **Budgeted amount** | Số tiền mỗi chu kỳ | `5` | |

Kéo xuống là **Budget scope**:

![Budget scope: All AWS services (Recommended) hoặc Filter specific AWS cost dimensions; Advanced options: Aggregate costs by Unblended costs]({{ site.baseurl }}/assets/images/post_225/console-12-budget-scope.jpg)

| Tham số | Nghĩa là gì | Chọn gì trong lab |
|---|---|---|
| **All AWS services** | Tính mọi chi phí của tài khoản | **Chọn mục này** |
| **Filter specific AWS cost dimensions** | Chỉ tính một phần, lọc theo service, Region, tag... Ví dụ chỉ tính chi phí có tag `Project=aws-lab` | Dùng khi một tài khoản chạy nhiều dự án |
| **Aggregate costs by** | Cách cộng chi phí: *Unblended* là giá thực bạn bị tính từng ngày; *Amortized* chia đều khoản trả trước (Savings Plans, Reserved) ra các ngày | Giữ **Unblended costs** |

Bước 3, **Configure alerts**. Mỗi budget có tối đa 5 alert. Bấm **Add an alert threshold**:

![Alert #1: Threshold 80, % of budgeted amount, Trigger Actual; dòng tóm tắt "khi chi phí thực tế vượt 80% (4 USD) của 5 USD"; Email recipients you@example.com]({{ site.baseurl }}/assets/images/post_225/console-13-budget-alert.jpg)

| Tham số | Nghĩa là gì | Chọn gì trong lab |
|---|---|---|
| **Threshold** | Ngưỡng, tính theo **% của budget** hoặc **số tiền tuyệt đối** | `80`, % of budgeted amount |
| **Trigger** → *Actual* | Báo khi chi phí **đã xảy ra** vượt ngưỡng | Alert #1: **Actual** |
| **Trigger** → *Forecasted* | Báo khi AWS **dự báo** cuối kỳ sẽ vượt ngưỡng. Báo sớm hơn, nhưng cần vài ngày dữ liệu mới dự báo được | Alert #2: 100%, **Forecasted** |
| **Email recipients** | Email nhận cảnh báo | Email của bạn |
| **Amazon SNS / Chatbot** | Gửi cảnh báo vào một SNS topic, hoặc vào Slack, Microsoft Teams | Bỏ qua. Bài 45 dùng SNS |

Bước 4 (**Attach actions**) cho phép tự động làm việc gì đó khi vượt ngưỡng: gắn một IAM policy chặn tạo tài nguyên mới, hoặc stop máy EC2, RDS. Bỏ qua bước này. Bước 5 xem lại rồi bấm **Create budget**.

Bạn chỉ cần **một** budget. Nếu đã tạo bằng template thì bấm **Cancel** ở chế độ Customize. Bài 3 sẽ tạo lại đúng budget này bằng AWS CLI và bằng Terraform.

#### 5. Tìm tài nguyên quên xoá ở mọi Region

Bài 1 đã nhắc: tài nguyên ở Region khác không hiện khi console đang chọn Singapore. Dưới đây là ba chỗ để tìm chúng.

**AWS Global View** (gõ "Global View" vào ô tìm kiếm của console) đếm tài nguyên ở **mọi Region** trên một trang:

![AWS Global View, phần Summary: Compute 0, Storage 0, Networking 383, Security 34]({{ site.baseurl }}/assets/images/post_225/console-14-global-view-summary.jpg)

![Region explorer: mỗi Region (Mumbai, Osaka, Seoul, Singapore, Sydney, Tokyo, Canada, Frankfurt, Ireland, London, Paris...) có 0 instance, 1 VPC, 3–4 subnet]({{ site.baseurl }}/assets/images/post_225/console-15-global-view-regions.jpg)

Tài khoản lab hiện có **0 máy EC2**: tốt. Nhưng *Networking* lại là 383. Đó là gì? Mỗi Region đều có sẵn một **default VPC** (mạng mặc định) cùng vài subnet, do AWS tạo khi mở tài khoản. Chúng **miễn phí** và vô hại, không cần xoá. Bài 8 sẽ giải thích VPC. Thứ cần để ý là các cột **Instances**, và ở công ty thì cả volume, load balancer, database.

**Bills** (Billing and Cost Management → Bills) chia hoá đơn tháng theo **service** rồi theo **Region**. Thấy một dòng tiền ở Region bạn không dùng là dấu hiệu có tài nguyên quên xoá ở đó.

**Cost Explorer** vẽ biểu đồ chi phí theo ngày, nhóm theo service, Region hoặc tag. Dùng nó để tìm ngày chi phí bắt đầu tăng.

Ở các bài sau, mọi tài nguyên của lab đều gắn tag `Project=aws-lab`. Bài 3 có một lệnh CLI liệt kê mọi tài nguyên mang tag này, để cuối buổi bạn kiểm tra đã xoá sạch chưa.

#### 6. Thói quen sau mỗi buổi lab

1. Làm theo mục **Dọn tài nguyên** ở cuối mỗi bài.
2. Mở **Global View**, kiểm tra cột Instances bằng 0 ở mọi Region.
3. Vài ngày một lần, mở **Bills**, xem tháng này đang tốn bao nhiêu, ở service nào.
4. Đọc ngay email cảnh báo của budget, đừng để dồn.

#### Dọn tài nguyên

Không có gì cần xoá. User, permission set, budget và organization đều miễn phí, và bạn sẽ dùng chúng suốt series.

#### Tóm tắt

- Tài khoản tạo từ 15/7/2025: credit + chọn Free plan (6 tháng, không bị trừ thẻ) hoặc Paid plan. Một số service có mức always free.
- Root: bật MFA, không tạo access key, không dùng hằng ngày. Nhớ danh sách việc chỉ root làm được.
- Làm việc hằng ngày bằng user của IAM Identity Center: mật khẩu + MFA, credential tạm thời, quyền đến từ permission set được gán vào tài khoản.
- Budget báo khi chi phí thực tế hoặc dự báo vượt ngưỡng. Nó không chặn chi phí, và dữ liệu có độ trễ vài giờ.
- Tìm tài nguyên quên xoá bằng Global View, Bills và Cost Explorer.

#### Góc ôn thi SAA

| Đề nói | Hướng tới |
|---|---|
| "bảo vệ root user" | Bật **MFA**, xoá access key của root, không dùng root hằng ngày |
| "nhiều nhân viên, nhiều tài khoản AWS, đăng nhập một lần" | **IAM Identity Center** (+ AWS Organizations). Có thể nối với Microsoft Entra ID, Okta, Google Workspace |
| "nhận cảnh báo khi chi phí vượt / sắp vượt một mức" | **AWS Budgets** (có cả ngưỡng *forecasted*) |
| "phân tích chi phí theo thời gian, theo service, theo tag" | **Cost Explorer** |
| "phát hiện chi phí tăng bất thường mà không cần đặt ngưỡng" | **Cost Anomaly Detection** |
| "ước tính chi phí trước khi xây hệ thống" | **AWS Pricing Calculator** |
| "khi vượt ngân sách thì tự động chặn tạo tài nguyên mới" | **Budget actions** (gắn IAM policy hoặc SCP) |

#### Câu hỏi ôn tập

**Câu 1.** Một startup có 5 developer dùng chung mật khẩu root để làm việc trên AWS. Cách nào tốt nhất để cải thiện bảo mật?

- A. Đổi mật khẩu root mỗi tuần và gửi cho mọi người qua chat.
- B. Tạo access key cho root, mỗi người dùng một bản sao.
- C. Bật MFA cho root, cất root đi; tạo user riêng cho từng người trong IAM Identity Center và cấp quyền qua permission set.
- D. Tạo một IAM user dùng chung cho cả 5 người.

<details markdown="1">
<summary>Đáp án</summary>

**C.** Mỗi người một danh tính riêng, quyền vừa đủ, có MFA, và root được khoá lại. A và D vẫn dùng chung danh tính, không biết ai làm gì. B tệ nhất: access key của root có toàn quyền và dễ lộ.
</details>

**Câu 2.** Việc nào sau đây **chỉ root user** làm được?

- A. Tạo máy EC2.
- B. Đóng tài khoản AWS.
- C. Tạo IAM role.
- D. Xem hoá đơn tháng.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Đóng tài khoản, đổi email và mật khẩu root là việc riêng của root. A và C làm được với IAM có quyền phù hợp. D làm được khi đã bật *IAM access to billing* (việc bật này thì chỉ root làm được).
</details>

**Câu 3.** Một công ty muốn nhận email **trước khi** chi phí tháng vượt 1.000 USD, dựa trên xu hướng chi tiêu hiện tại. Cấu hình nào phù hợp?

- A. AWS Budgets, alert với trigger *Forecasted* ở ngưỡng 100%.
- B. AWS Budgets, alert với trigger *Actual* ở ngưỡng 100%.
- C. Cost Explorer, xem biểu đồ mỗi sáng.
- D. AWS Pricing Calculator.

<details markdown="1">
<summary>Đáp án</summary>

**A.** *Forecasted* báo khi AWS dự đoán cuối tháng sẽ vượt ngưỡng, tức báo trước. B chỉ báo khi đã vượt. C không tự động gửi gì. D dùng để ước tính trước khi xây hệ thống, không theo dõi chi phí thật.
</details>

**Câu 4.** Một developer lo rằng access key trên laptop có thể bị lộ. Cách nào giảm rủi ro này tốt nhất?

- A. Mã hoá file `~/.aws/credentials`.
- B. Dùng IAM Identity Center, lấy credential tạm thời bằng `aws sso login` thay cho access key dài hạn.
- C. Đổi access key mỗi năm một lần.
- D. Tạo access key cho root thay cho IAM user.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Credential tạm thời tự hết hạn sau vài giờ, nên dù lộ thì thiệt hại cũng bị giới hạn. A và C giảm rủi ro rất ít: key vẫn dài hạn. D làm mọi thứ tệ hơn.
</details>

**Câu 5.** Hoá đơn tăng nhưng trang EC2 trên console (đang chọn Singapore) không có máy nào đang chạy. Bước nào giúp tìm ra nguyên nhân nhanh nhất?

- A. Mở ticket hỗ trợ với AWS.
- B. Xem Bills hoặc Cost Explorer theo service và Region, và dùng AWS Global View để tìm tài nguyên ở các Region khác.
- C. Xoá default VPC ở mọi Region.
- D. Đóng tài khoản và tạo tài khoản mới.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Hoá đơn theo service và Region cho biết tiền đi đâu, Global View cho biết tài nguyên nằm đâu. C sai: default VPC miễn phí. A và D không cần thiết.
</details>

Bài tiếp theo cài bộ đồ nghề: AWS CLI đăng nhập bằng user vừa tạo, gọi AWS từ code Python, và tạo budget đầu tiên bằng Terraform.
