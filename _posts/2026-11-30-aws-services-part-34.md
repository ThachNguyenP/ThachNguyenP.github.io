---
layout: post
title:  "257. AWS cho backend developer (Bài 34: Parameter Store và Secrets Manager: cấu hình, bí mật, phiên bản, tham chiếu và replica)."
date:   2026-11-30 13:30:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, Systems Manager, Parameter Store, Secrets Manager, IAM, Terraform]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 34
---
Tới giờ, cấu hình của todo API nằm trong file `/etc/todo-api.env` mà user data ghi ra lúc máy khởi động: tên bảng DynamoDB, region, phiên bản app. Cách này đơn giản, nhưng muốn đổi một giá trị, dù chỉ là một dòng thông báo, ta phải sửa Terraform, tạo launch template mới và thay toàn bộ máy app. Giá trị cũng nằm rải rác trong `terraform.tfvars`, user data và state, không có lịch sử thay đổi, không phân quyền ai được đọc giá trị nào.

AWS có hai dịch vụ để cất cấu hình và bí mật ở một nơi riêng: **Systems Manager Parameter Store** và **Secrets Manager**. Bài 28 đã dùng Secrets Manager cho mật khẩu RDS: RDS tạo secret, tự đổi mật khẩu 7 ngày một lần, app đọc lại khi kết nối bị từ chối. Bài này đi tiếp từ đó. Phần đầu tìm hiểu Parameter Store một cách đầy đủ (kiểu, tier, phiên bản, label, cây đường dẫn, parameter công khai) rồi chuyển cấu hình của todo API vào đó, để đổi thông báo trên trang mà không deploy. Phần sau xem những tính năng của Secrets Manager mà Bài 28 chưa dùng: phiên bản và staging label, đọc secret qua Parameter Store, chép secret sang region khác, xoá có thời gian khôi phục.

> **Trong bài này**
> - **Bạn sẽ làm được:** phân biệt cấu hình và bí mật, chọn nơi cất phù hợp; tạo parameter String, StringList, SecureString; dùng phiên bản và label; đọc cả cây bằng `GetParametersByPath`; cấp quyền IAM theo đường dẫn; dùng parameter công khai của AWS; hiểu Standard và Advanced tier; cho app đọc cấu hình từ Parameter Store và đổi giá trị không cần deploy; tạo secret, đọc phiên bản cũ, đọc secret qua Parameter Store, chép secret sang Tokyo, xoá và khôi phục secret.
> - **Thời gian:** khoảng 1,5 giờ. Thay máy app mất khoảng 5 phút.
> - **Chi phí:** parameter Standard miễn phí. Parameter Advanced 0,05 USD mỗi tháng, tính theo giờ. Secret 0,40 USD mỗi tháng (tính theo thời gian tồn tại) và 0,05 USD mỗi 10.000 lần gọi API. Ba interface endpoint cho SSM ở hai AZ khoảng 0,078 USD mỗi giờ. ALB và hai máy app khoảng 0,05 USD mỗi giờ.
> - **Cần có:** bảng `todos`, `infra/network`, `infra/asg`, `infra/web` từ Bài 32 và 33.
> - **Đề thi SAA-C03:** thuộc D1 (bảo mật). Đề hay hỏi: chọn Parameter Store hay Secrets Manager, tự đổi mật khẩu database, cấu hình theo môi trường, quyền đọc theo đường dẫn, lấy AMI mới nhất.

> **Thuật ngữ trong bài**
> - **Parameter**: một cặp tên và giá trị trong Parameter Store. Tên có dạng đường dẫn, ví dụ `/todo/prod/ddb_table`.
> - **SecureString**: parameter có giá trị được mã hoá bằng một KMS key.
> - **Tier**: hạng của parameter, Standard (miễn phí) hoặc Advanced (trả tiền, nhiều tính năng hơn).
> - **Label**: tên gắn vào một phiên bản cụ thể của parameter, ví dụ `live`.
> - **Secret**: một giá trị bí mật trong Secrets Manager, thường là JSON chứa nhiều trường.
> - **Staging label**: nhãn gắn vào phiên bản của secret: `AWSCURRENT` (đang dùng), `AWSPREVIOUS` (bản trước), `AWSPENDING` (đang được tạo trong lúc rotation).
> - **Rotation**: đổi giá trị bí mật theo lịch, cập nhật cả secret lẫn hệ thống dùng nó.

#### 1. Cấu hình và bí mật để ở đâu

Không phải giá trị nào cũng cần cùng mức bảo vệ. Tên bảng DynamoDB hay dòng thông báo trên trang là **cấu hình**: lộ ra không gây hại, nhưng nên đổi được dễ dàng và có lịch sử. Mật khẩu database, token gọi dịch vụ bên ngoài là **bí mật**: phải mã hoá, giới hạn người đọc, lý tưởng là tự đổi định kỳ.

| | Biến môi trường trong user data | Parameter Store | Secrets Manager |
|---|---|---|---|
| Hợp với | Vài giá trị cố định, gắn với máy | Cấu hình, và bí mật đơn giản (SecureString) | Bí mật cần rotation, dùng chung nhiều account hoặc region |
| Đổi giá trị | Phải thay máy | Gọi API, app đọc lại | Gọi API, hoặc tự đổi theo lịch |
| Lịch sử | Không | Mỗi lần ghi là một phiên bản | Phiên bản và staging label |
| Mã hoá | Không | SecureString dùng KMS | Luôn mã hoá bằng KMS |
| Phân quyền | Ai vào được máy thì đọc được | IAM theo tên hoặc đường dẫn | IAM và resource policy trên từng secret |
| Tự đổi định kỳ | Không | Không | Có (managed rotation hoặc Lambda) |
| Chép sang region khác | Không | Không | Có (replica secret) |
| Giá | Miễn phí | Standard miễn phí | 0,40 USD mỗi secret mỗi tháng |

Chính tài liệu của Parameter Store khuyên: nếu cần tự đổi định kỳ, truy cập từ account khác hoặc audit chi tiết cho thông tin đăng nhập, hãy dùng Secrets Manager. Cách làm phổ biến là kết hợp cả hai: cấu hình ở Parameter Store, bí mật ở Secrets Manager.

#### 2. Parameter Store

##### 2.1. Form tạo parameter trên console

Parameter Store nằm trong **Systems Manager**. Trang **My parameters** liệt kê các parameter của account trong region hiện tại, kèm tier, kiểu và data type:

![Danh sách parameter: các parameter /todo/lab và /todo/prod, cột Tier, Type, Data type](/assets/images/post_257/console-01-parameters.jpg)

Bấm **Create parameter**. Sau ô **Name** là hai lựa chọn tier, rồi ba kiểu:

![Form tạo parameter: Standard và Advanced tier, ba kiểu String, StringList, SecureString](/assets/images/post_257/console-02-tier-type.jpg)

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| Name | Tên dạng đường dẫn, phân cấp bằng `/` | `/todo/prod/<tên>` | Thêm tầng môi trường (`/todo/dev/...`) khi có nhiều môi trường |
| Tier | Standard: tối đa 4 KB, 10.000 parameter mỗi account mỗi region, miễn phí. Advanced: 8 KB, 100.000 parameter, có policy, chia sẻ được sang account khác, 0,05 USD mỗi tháng | Standard | Giá trị lớn hơn 4 KB, cần hết hạn tự động, hoặc cần chia sẻ sang account khác |
| Type | String, StringList (danh sách cách nhau bằng dấu phẩy) hoặc SecureString (mã hoá bằng KMS) | String cho cấu hình | SecureString cho giá trị bí mật |
| Data type | `text` (không kiểm tra) hoặc `aws:ec2:image` (phải là AMI ID có thật) | `text` | `aws:ec2:image` khi parameter chứa AMI ID |
| KMS key (SecureString) | Key dùng để mã hoá giá trị | Key do AWS quản lý `alias/aws/ssm` | Customer managed key khi cần kiểm soát ai được giải mã (Bài 35) |
| Value | Giá trị | Tuỳ parameter | |

Một lưu ý về tier: nâng Standard lên Advanced được, nhưng không hạ ngược lại được (mục 2.6).

##### 2.2. Ba kiểu parameter

Tạo mỗi kiểu một parameter dưới `/todo/lab`, nhánh dùng để thử trong bài:

```
$ aws ssm put-parameter --name /todo/lab/page_size --type String --value 20
{
    "Version": 1,
    "Tier": "Standard"
}

$ aws ssm put-parameter --name /todo/lab/allowed_types --type StringList --value image/jpeg,image/png,application/pdf
{
    "Version": 1,
    "Tier": "Standard"
}

$ aws ssm put-parameter --name /todo/lab/webhook_token --type SecureString --value lab-token-1797179899-not-real
{
    "Version": 1,
    "Tier": "Standard"
}
```

Mỗi parameter bắt đầu ở phiên bản 1, tier Standard. Đọc SecureString mà không yêu cầu giải mã thì chỉ nhận được bản đã mã hoá:

```
$ aws ssm get-parameter --name /todo/lab/webhook_token --query "Parameter.{Type:Type,Value:Value,Version:Version}"
{
    "Type": "SecureString",
    "Value": "AQICAHhM4w0VmJeXF5l4Jrsi7rYNprhX47J0YR6QxQNtxtJx6wEIocutSzR/loIQi8OFeCAqAAAAezB5BgkqhkiG9w0BBwagbDBqAgEAMGUGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMA6NeTJr1qcyCiBsMAgEQgDiQviiU3bGKhjj13UsovUmJeCKoTBxJQq0LCu1e97WkAmcKzxjw5a3bFiNTwoTAkxc9mmebzMFMYw==",
    "Version": 1
}
```

Thêm `--with-decryption` thì Parameter Store gọi KMS giải mã giúp. `get-parameters-by-path` đọc mọi parameter dưới một đường dẫn trong một lệnh:

```
$ aws ssm get-parameters-by-path --path /todo/lab --with-decryption --query "Parameters[].{Name:Name,Type:Type,Value:Value}" --output table
-------------------------------------------------------------------------------------
|                                GetParametersByPath                                |
+--------------------------+---------------+----------------------------------------+
|           Name           |     Type      |                 Value                  |
+--------------------------+---------------+----------------------------------------+
|  /todo/lab/allowed_types |  StringList   |  image/jpeg,image/png,application/pdf  |
|  /todo/lab/page_size     |  String       |  20                                    |
|  /todo/lab/webhook_token |  SecureString |  lab-token-1797179899-not-real         |
+--------------------------+---------------+----------------------------------------+

$ aws ssm describe-parameters --parameter-filters Key=Name,Option=BeginsWith,Values=/todo/lab --query "Parameters[].{Name:Name,Type:Type,Tier:Tier,KeyId:KeyId,DataType:DataType}" --output table
--------------------------------------------------------------------------------------
|                                 DescribeParameters                                 |
+----------+----------------+---------------------------+-----------+----------------+
| DataType |     KeyId      |           Name            |   Tier    |     Type       |
+----------+----------------+---------------------------+-----------+----------------+
|  text    |  None          |  /todo/lab/allowed_types  |  Standard |  StringList    |
|  text    |  None          |  /todo/lab/page_size      |  Standard |  String        |
|  text    |  alias/aws/ssm |  /todo/lab/webhook_token  |  Standard |  SecureString  |
+----------+----------------+---------------------------+-----------+----------------+
```

Không chỉ định key thì SecureString dùng `alias/aws/ssm`, key do AWS tạo và quản lý cho Parameter Store trong account. Key này cho mọi IAM principal trong account dùng để giải mã, và bạn không sửa được policy của nó. Vì vậy ai có quyền `ssm:GetParameter` trên parameter là đọc được giá trị. Muốn tách quyền "đọc parameter" và "giải mã", cần một customer managed key; Bài 35 làm đúng việc đó.

`StringList` thực chất là một chuỗi có dấu phẩy; app tự tách. Nó chỉ khác `String` ở chỗ báo cho người đọc và các công cụ biết đây là danh sách.

##### 2.3. Phiên bản và label

Mỗi lần ghi đè một parameter tạo ra một phiên bản mới. Ghi lại một tên đã có mà không có `--overwrite` thì bị từ chối, để tránh ghi nhầm:

```
$ aws ssm put-parameter --name /todo/lab/page_size --type String --value 50

aws: [ERROR]: An error occurred (ParameterAlreadyExists) when calling the PutParameter operation: The parameter already exists. To overwrite this value, set the overwrite option in the request to true.

$ aws ssm put-parameter --name /todo/lab/page_size --type String --value 50 --overwrite --query Version
2

$ aws ssm put-parameter --name /todo/lab/page_size --type String --value 100 --overwrite --query Version
3

$ aws ssm get-parameter-history --name /todo/lab/page_size --query "Parameters[].{Version:Version,Value:Value,Labels:join(',',Labels)}" --output table
--------------------------------
|      GetParameterHistory     |
+--------+---------+-----------+
| Labels |  Value  |  Version  |
+--------+---------+-----------+
|        |  20     |  1        |
|        |  50     |  2        |
|        |  100    |  3        |
+--------+---------+-----------+
```

Lịch sử cho biết giá trị nào được dùng khi nào. Đọc mặc định luôn trả phiên bản mới nhất. Đôi khi ta muốn ghi giá trị mới trước, kiểm tra, rồi mới cho app dùng. **Label** làm việc đó: gắn tên `live` vào một phiên bản, app đọc `tên:live` thay vì tên trần.

```
$ aws ssm label-parameter-version --name /todo/lab/page_size --parameter-version 2 --labels live
{
    "InvalidLabels": [],
    "ParameterVersion": 2
}

$ aws ssm get-parameter --name /todo/lab/page_size:live --query "Parameter.{Value:Value,Version:Version,Selector:Selector}"
{
    "Value": "50",
    "Version": 2,
    "Selector": ":live"
}

$ aws ssm get-parameter --name /todo/lab/page_size --query "Parameter.{Value:Value,Version:Version}"
{
    "Value": "100",
    "Version": 3
}
```

Tên trần trả phiên bản 3 (mới nhất), còn `:live` trả phiên bản 2. Khi đã sẵn sàng, chuyển label sang phiên bản 3; một label chỉ nằm trên một phiên bản tại một thời điểm, nên gắn vào phiên bản 3 là tự gỡ khỏi phiên bản 2. Muốn quay lại, chuyển label về phiên bản cũ. Cũng đọc được một phiên bản cụ thể bằng số:

```
$ aws ssm label-parameter-version --name /todo/lab/page_size --parameter-version 3 --labels live
{
    "InvalidLabels": [],
    "ParameterVersion": 3
}

$ aws ssm get-parameter --name /todo/lab/page_size:live --query "Parameter.{Value:Value,Version:Version}"
{
    "Value": "100",
    "Version": 3
}

$ aws ssm get-parameter --name /todo/lab/page_size:1 --query "Parameter.{Value:Value,Version:Version}"
{
    "Value": "20",
    "Version": 1
}
```

Label có vài luật đặt tên: không bắt đầu bằng số, không bắt đầu bằng `aws` hay `ssm`, tối đa 10 label mỗi phiên bản. Label sai luật không gây lỗi cả lệnh mà nằm trong `InvalidLabels`, nên phải đọc kết quả:

```
$ aws ssm label-parameter-version --name /todo/lab/page_size --parameter-version 1 --labels 2026-prod aws-live
{
    "InvalidLabels": [
        "2026-prod",
        "aws-live"
    ],
    "ParameterVersion": 1
}

$ aws ssm get-parameter-history --name /todo/lab/page_size --query "Parameters[].{Version:Version,Value:Value,Labels:join(',',Labels)}" --output table
--------------------------------
|      GetParameterHistory     |
+--------+---------+-----------+
| Labels |  Value  |  Version  |
+--------+---------+-----------+
|        |  20     |  1        |
|        |  50     |  2        |
|  live  |  100    |  3        |
+--------+---------+-----------+
```

##### 2.4. Cây đường dẫn và quyền IAM

Đặt tên theo dạng `/<app>/<môi trường>/<tên>` mang lại hai lợi ích. Thứ nhất, app đọc cả cấu hình của mình bằng một lệnh `GetParametersByPath` thay vì gọi từng tên. Thứ hai, quyền IAM cấp được theo nhánh: máy app môi trường `prod` chỉ đọc `/todo/prod/*`, không đọc được `/todo/dev/*` hay parameter của app khác.

Có một chi tiết dễ sai khi viết policy: `GetParametersByPath` được kiểm quyền trên **chính đường dẫn được hỏi** (ARN `parameter/todo/prod`), còn `GetParameter` kiểm trên **từng parameter** (`parameter/todo/prod/ddb_table`). Policy cho app ở mục 3.3 cấp cả hai ARN.

##### 2.5. Parameter công khai và data type AMI

AWS công bố một số parameter dưới `/aws/service/`, ai cũng đọc được: AMI mới nhất của Amazon Linux và Windows, danh sách region và dịch vụ. Stack `infra/asg` đã dùng cách này từ trước để lấy AMI Amazon Linux 2023 cho ARM, thay vì ghi cứng AMI ID (AMI ID khác nhau giữa các region và đổi sau mỗi bản vá):

```hcl
data "aws_ssm_parameter" "al2023_arm" {
  name = "/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-arm64"
}
```

Liệt kê các AMI Amazon Linux 2023 đang có ở Singapore:

```
$ aws ssm get-parameters-by-path --path /aws/service/ami-amazon-linux-latest --query "Parameters[?contains(Name,'al2023')].[Name,Value]" --output text
/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-6.1-arm64	ami-02c6616e3d98d8b63
/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-6.1-x86_64	ami-0e9d158e0ff139992
/aws/service/ami-amazon-linux-latest/al2023-ami-minimal-kernel-6.18-arm64	ami-045ce1df0729da62d
/aws/service/ami-amazon-linux-latest/al2023-ami-minimal-kernel-default-arm64	ami-045ce1df0729da62d
/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-6.12-x86_64	ami-0c22fa1556d5e2cdb
/aws/service/ami-amazon-linux-latest/al2023-ami-minimal-kernel-6.1-arm64	ami-0d64d71a2c7bc056d
/aws/service/ami-amazon-linux-latest/al2023-ami-minimal-kernel-6.1-x86_64	ami-0086937f836386a77
/aws/service/ami-amazon-linux-latest/al2023-ami-minimal-kernel-6.12-arm64	ami-0f554dd3097bf2682
/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-6.18-arm64	ami-03e151cbb15898aa9
/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-x86_64	ami-0e7a84b41899dd92c
/aws/service/ami-amazon-linux-latest/al2023-ami-minimal-kernel-6.18-x86_64	ami-0f38190328848ecd6
/aws/service/ami-amazon-linux-latest/al2023-ami-minimal-kernel-default-x86_64	ami-0f38190328848ecd6
/aws/service/ami-amazon-linux-latest/al2023-ami-minimal-kernel-6.12-x86_64	ami-03c5970bfd2df6452
/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-6.12-arm64	ami-0d8e66ddcc40ef829
/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-6.18-x86_64	ami-0e7a84b41899dd92c
/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-arm64	ami-03e151cbb15898aa9

$ aws ssm get-parameter --name /aws/service/global-infrastructure/regions/ap-southeast-1/longName --query Parameter.Value --output text
Asia Pacific (Singapore)
```

`kernel-default-arm64` và `kernel-6.18-arm64` cùng trỏ tới một AMI: "default" là tên ổn định trỏ tới kernel mặc định hiện tại.

Khi tự lưu AMI ID (ví dụ AMI đã build sẵn app), dùng data type `aws:ec2:image` để Parameter Store kiểm tra giá trị có phải AMI có thật không. Việc kiểm tra chạy bất đồng bộ, sau khi lệnh ghi đã trả về:

```
$ aws ssm put-parameter --name /todo/lab/base_ami --type String --data-type aws:ec2:image --value ami-03e151cbb15898aa9
{
    "Version": 1,
    "Tier": "Standard"
}

$ aws ssm put-parameter --name /todo/lab/bad_ami --type String --data-type aws:ec2:image --value ami-0000000000000000x
{
    "Version": 1,
    "Tier": "Standard"
}
```

Cả hai lệnh đều trả về thành công. Khoảng 10 giây sau:

```
# 23:38:50, khoảng 10 giây sau lệnh put-parameter
$ aws ssm get-parameters --names /todo/lab/base_ami /todo/lab/bad_ami --query "{Found:Parameters[].Name,Invalid:InvalidParameters}"
{
    "Found": [
        "/todo/lab/base_ami"
    ],
    "Invalid": [
        "/todo/lab/bad_ami"
    ]
}
```

`bad_ami` không qua được bước kiểm tra nên không được tạo. Vì lệnh ghi không báo lỗi, script tự động nên đọc lại sau khi ghi, hoặc theo dõi sự kiện kết quả kiểm tra qua EventBridge.

##### 2.6. Advanced tier, policy và throughput

Advanced tier cho thêm ba thứ: giá trị tới 8 KB, chia sẻ parameter sang account khác, và **parameter policy**. Có ba loại policy:

- `Expiration`: tự xoá parameter vào một thời điểm.
- `ExpirationNotification`: gửi sự kiện tới EventBridge trước khi hết hạn.
- `NoChangeNotification`: gửi sự kiện khi parameter không được đổi sau một khoảng thời gian, ví dụ nhắc đổi một token đã quá 90 ngày.

Tạo một thông báo bảo trì tự biến mất sau một giờ:

```
$ aws ssm put-parameter --name /todo/lab/maintenance_note --type String --tier Advanced --value "Bảo trì lúc 02:00" --policies '[{"Type":"Expiration","Version":"1.0","Attributes":{"Timestamp":"2026-12-13T17:38:42.000Z"}}]'
{
    "Version": 1,
    "Tier": "Advanced"
}

$ aws ssm describe-parameters --parameter-filters Key=Name,Values=/todo/lab/maintenance_note --query "Parameters[0].{Tier:Tier,Policies:Policies[].PolicyText}"
{
    "Tier": "Advanced",
    "Policies": [
        "{\"Type\":\"Expiration\",\"Version\":\"1.0\",\"Attributes\":{\"Timestamp\":\"2026-12-13T17:38:42Z\"}}"
    ]
}

$ aws ssm put-parameter --name /todo/lab/maintenance_note --type String --tier Standard --value "Bảo trì lúc 03:00" --overwrite

aws: [ERROR]: An error occurred (ValidationException) when calling the PutParameter operation: This parameter uses the advanced-parameter tier. You can't downgrade a parameter from the advanced-parameter tier to the standard-parameter tier. If necessary, you can delete the advanced parameter and recreate it as a standard parameter. Be aware that standard parameters have a value limit of 4096 characters.
```

Lệnh cuối cho thấy không hạ tier được: muốn về Standard phải xoá rồi tạo lại.

Ngoài tier còn có **throughput**. Mặc định, ba API `GetParameter`, `GetParameters`, `GetParametersByPath` dùng chung giới hạn 40 lần gọi mỗi giây cho cả account trong một region. Vượt mức đó, API trả lỗi throttle. Bật **higher throughput** trong Settings nâng giới hạn (GetParameter lên 10.000 lần mỗi giây), nhưng tính 0,05 USD mỗi 10.000 lần tương tác, mỗi parameter được trả về tính là một lần. Với app đọc cấu hình lúc khởi động và đọc lại mỗi phút như todo API, 40 lần mỗi giây là thừa. Với Lambda chạy hàng trăm lần mỗi giây mà mỗi lần đều gọi Parameter Store, cần cache giá trị trong code hoặc bật higher throughput.

#### 3. Cho app đọc cấu hình từ Parameter Store

Phần này chuyển cấu hình của todo API vào nhánh `/todo/prod`, rồi đổi dòng thông báo trên trang mà không deploy lại.

##### 3.1. Interface endpoint cho SSM

Máy app nằm trong subnet private, không có NAT (Bài 15). Gọi DynamoDB và S3 đã có gateway endpoint miễn phí, nhưng Systems Manager chỉ có **interface endpoint**, tính tiền theo giờ mỗi AZ. Stack `infra/network` đã có sẵn biến `enable_ssm_endpoints` từ trước, tạo endpoint cho `ssm` cùng `ssmmessages` và `ec2messages` (hai cái sau dành cho Session Manager). Bật nó trong `infra/network/terraform.tfvars`:

```hcl
enable_ssm_endpoints = true # Bài 34: app đọc Parameter Store qua interface endpoint
```

```
aws_security_group.endpoints[0]: Creation complete after 2s [id=sg-0c42204b4a3126f1c]
aws_vpc_security_group_ingress_rule.endpoints_https[0]: Creation complete after 0s [id=sgr-0c7efcf2cff056aab]
aws_vpc_endpoint.ssm["ssmmessages"]: Creation complete after 32s [id=vpce-018b4c997e95483e8]
aws_vpc_endpoint.ssm["ec2messages"]: Creation complete after 42s [id=vpce-050a174409c22aa88]
aws_vpc_endpoint.ssm["ssm"]: Creation complete after 42s [id=vpce-0654a2fa30b36beee]
Apply complete! Resources: 5 added, 0 changed, 0 destroyed.
```

Ba endpoint, mỗi cái ở hai subnet private, là sáu "endpoint-giờ", khoảng 0,078 USD mỗi giờ. Nếu chỉ cần Parameter Store, một endpoint `ssm` là đủ (khoảng 0,026 USD mỗi giờ). Endpoint có `private_dns_enabled = true`, nên tên `ssm.ap-southeast-1.amazonaws.com` trên máy app trỏ về IP private của endpoint; code không cần biết endpoint tồn tại.

##### 3.2. Stack infra/config

Các parameter của app thuộc về app, không thuộc về hạ tầng chạy app, nên tôi đặt chúng trong một stack riêng `infra/config`:

```hcl
# Bài 34: cấu hình của todo API trong Parameter Store, theo cây /todo/<env>/.
# App đọc cả nhánh bằng một lệnh GetParametersByPath lúc khởi động.
locals {
  path = "/todo/${var.env}"
}

resource "aws_ssm_parameter" "ddb_table" {
  name        = "${local.path}/ddb_table"
  description = "Bảng DynamoDB chứa todo"
  type        = "String"
  value       = "todos"
}

resource "aws_ssm_parameter" "cors_origin" {
  name        = "${local.path}/cors_origin"
  description = "Origin được phép gọi API từ trình duyệt"
  type        = "String"
  value       = "https://todo.${var.domain}"
}

# Thông báo hiện trên trang. Giá trị do người vận hành đổi bằng console hoặc CLI,
# app tự đọc lại mỗi 60 giây. ignore_changes để Terraform không ghi đè giá trị đó
# ở lần apply sau: Terraform chỉ tạo parameter, không quản lý nội dung.
resource "aws_ssm_parameter" "notice" {
  name        = "${local.path}/notice"
  description = "Thông báo hiện trên trang, đổi không cần deploy"
  type        = "String"
  value       = "Chào mừng tới todo API"

  lifecycle {
    ignore_changes = [value]
  }
}
```

`var.env` mặc định `prod`, `var.domain` đặt trong `terraform.tfvars` (`domain = "example.com"`). Apply tạo ba parameter trong khoảng một giây.

Ở đây cố ý không có SecureString. Nếu khai báo bí mật bằng `aws_ssm_parameter` với `value` trong code, giá trị sẽ nằm trong file Terraform và trong state dạng rõ. Bí mật nên được tạo ngoài Terraform (CLI, console) hoặc do dịch vụ tự sinh, như mật khẩu RDS ở Bài 28.

##### 3.3. Quyền cho máy app

Trong `infra/asg/iam.tf`, thêm policy chỉ khi biến `config_path` có giá trị:

```hcl
# Bài 34: đọc cấu hình trong Parameter Store, chỉ dưới đường dẫn của app.
# GetParametersByPath được kiểm quyền trên chính đường dẫn được hỏi (parameter/todo/prod),
# GetParameter trên từng parameter (parameter/todo/prod/...), nên cấp cả hai.
data "aws_iam_policy_document" "config" {
  count = var.config_path == "" ? 0 : 1
  statement {
    actions = ["ssm:GetParametersByPath", "ssm:GetParameter", "ssm:GetParameters"]
    resources = [
      "arn:aws:ssm:${var.region}:${data.aws_caller_identity.me.account_id}:parameter${var.config_path}",
      "arn:aws:ssm:${var.region}:${data.aws_caller_identity.me.account_id}:parameter${var.config_path}/*",
    ]
  }
}

resource "aws_iam_role_policy" "config" {
  count  = var.config_path == "" ? 0 : 1
  name   = "todo-config"
  role   = aws_iam_role.app.id
  policy = data.aws_iam_policy_document.config[0].json
}
```

Chú ý ARN không có dấu `/` giữa `parameter` và đường dẫn, vì đường dẫn đã bắt đầu bằng `/`. Không cần quyền `kms:Decrypt`: các parameter là String, và kể cả SecureString dùng `aws/ssm` thì key đó đã cho mọi principal trong account giải mã (mục 2.2).

Quyền DynamoDB của app vẫn ghi tên bảng `todos` trong `var.ddb_table`. Tên bảng giờ là cấu hình app đọc từ Parameter Store, nhưng việc app được ghi vào bảng nào là quyết định về bảo mật, thuộc về hạ tầng.

##### 3.4. Code của app

Đầu `api/app.py`, trước mọi dòng đọc biến môi trường, thêm phần đọc Parameter Store. Mỗi parameter dưới `CONFIG_PATH` thành một biến môi trường: `/todo/prod/ddb_table` thành `DDB_TABLE`. Biến đã đặt sẵn vẫn được ưu tiên (`setdefault`), để khi cần có thể ghi đè một giá trị trên một máy mà không sửa Parameter Store.

```python
# Bài 34: khi có CONFIG_PATH (ví dụ /todo/prod), đọc mọi parameter dưới đường dẫn đó
# và đưa vào biến môi trường: /todo/prod/ddb_table -> DDB_TABLE. Biến đặt sẵn vẫn được ưu tiên.
CONFIG_PATH = os.environ.get("CONFIG_PATH")
CONFIG = {"source": "env", "loaded_at": None, "notice": os.environ.get("NOTICE")}


def load_config():
    import boto3
    ssm = boto3.client("ssm", region_name=os.environ.get("AWS_REGION", "ap-southeast-1"))
    values, kw = {}, {}
    while True:  # GetParametersByPath trả theo trang
        page = ssm.get_parameters_by_path(Path=CONFIG_PATH, Recursive=True, WithDecryption=True, **kw)
        for p in page["Parameters"]:
            values[p["Name"].rsplit("/", 1)[1].upper()] = p["Value"]
        if "NextToken" not in page:
            return values
        kw = {"NextToken": page["NextToken"]}


def refresh_config():
    # Chỉ NOTICE được đọc lại mỗi 60 giây; các giá trị khác cần khởi động lại app.
    while True:
        time.sleep(60)
        try:
            CONFIG.update(notice=load_config().get("NOTICE"), loaded_at=time.strftime("%H:%M:%S"))
        except Exception as e:  # lỗi tạm thời: giữ giá trị cũ, thử lại lần sau
            print(f"config refresh failed: {e}", flush=True)


if CONFIG_PATH:
    for k, v in load_config().items():
        os.environ.setdefault(k, v)
    CONFIG.update(source="parameter-store " + CONFIG_PATH, loaded_at=time.strftime("%H:%M:%S"),
                  notice=os.environ.get("NOTICE"))
```

Hai quyết định đáng nói. Thứ nhất, nếu lần đọc lúc khởi động lỗi, app dừng hẳn (exception không bị bắt): chạy với cấu hình thiếu còn tệ hơn không chạy, và systemd sẽ khởi động lại sau 2 giây. Thứ hai, chỉ `NOTICE` được đọc lại định kỳ. Tên bảng hay CORS đổi giữa chừng có thể làm app chạy nửa cũ nửa mới; những giá trị đó nên đổi kèm một lần thay máy có kiểm soát.

Hàm main khởi động luồng đọc lại, và `/api/info` trả thêm `CONFIG`:

```python
    if CONFIG_PATH:
        threading.Thread(target=refresh_config, daemon=True).start()
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()
```

Trong `userdata.sh.tftpl`, khi có `config_path`, file môi trường chỉ còn đường dẫn và region; `DDB_TABLE` không còn ở đây nữa:

```
%{ if config_path != "" ~}
# Bài 34: phần cấu hình còn lại nằm trong Parameter Store, dưới đường dẫn này
CONFIG_PATH=${config_path}
AWS_REGION=${region}
%{ else ~}%{ if ddb_table != "" ~}
DDB_TABLE=${ddb_table}
AWS_REGION=${region}
%{ endif ~}%{ endif ~}
```

`terraform.tfvars` của `infra/asg` đổi `app_version = "v5"` và thêm `config_path = "/todo/prod"`.

##### 3.5. Apply và kiểm tra

Plan có ba thay đổi: tạo `aws_iam_role_policy.config[0]`, sửa launch template (user data mới), và sửa Auto Scaling Group trỏ sang phiên bản launch template mới. Apply mất 11 giây, rồi instance refresh thay hai máy theo kiểu rolling, giữ 100% máy healthy, mất khoảng 4 phút rưỡi (23:41:57 tới 23:46:34).

```
$ curl -s https://todo.example.com/api/info | python3 -m json.tool
{
    "version": "v5",
    "host": "ip-10-0-10-143.ap-southeast-1.compute.internal",
    "attachments": false,
    "storage": "dynamodb",
    "config": {
        "source": "parameter-store /todo/prod",
        "loaded_at": "16:46:46",
        "notice": "Chào mừng tới todo API"
    }
}
```

App đọc cấu hình từ `/todo/prod`, vẫn dùng DynamoDB dù file môi trường không còn `DDB_TABLE`. `notice` hiện dạng `\u...` vì `json.tool` mã hoá ký tự ngoài ASCII; giá trị là "Chào mừng tới todo API". Giờ trên máy là UTC, nên 16:46 là 23:46 giờ Việt Nam.

Trên một máy app (vào bằng EC2 Instance Connect Endpoint như ở Bài 28), dòng khởi động trong log và file môi trường:

```
Dec 13 16:42:45 ip-10-0-11-11.ap-southeast-1.compute.internal python3[2190]: todo API v5 listening on 0.0.0.0:8000, storage: dynamodb todos, attachments bucket: -, config: parameter-store /todo/prod

PORT=8000
DATA_FILE=/var/lib/todo/todos.json
APP_VERSION=v5
# Bài 34: phần cấu hình còn lại nằm trong Parameter Store, dưới đường dẫn này
CONFIG_PATH=/todo/prod
AWS_REGION=ap-southeast-1
```

Thử quyền của máy app bằng AWS CLI có sẵn trên Amazon Linux, dùng chính IAM role của máy:

```
$ aws ssm get-parameters-by-path --path /todo/prod --query "Parameters[].[Name,Value]" --output text
/todo/prod/cors_origin	https://todo.example.com
/todo/prod/ddb_table	todos
/todo/prod/notice	Chào mừng tới todo API

$ aws ssm get-parameter --name /todo/lab/webhook_token --with-decryption --query Parameter.Value

aws: [ERROR]: An error occurred (AccessDeniedException) when calling the GetParameter operation: User: arn:aws:sts::111122223333:assumed-role/todo-asg-app-role/i-06d92077b24eeb1cc is not authorized to perform: ssm:GetParameter on resource: arn:aws:ssm:ap-southeast-1:111122223333:parameter/todo/lab/webhook_token because no identity-based policy allows the ssm:GetParameter action

$ aws ssm get-parameters-by-path --path /todo --recursive --query "Parameters[].Name"

aws: [ERROR]: An error occurred (AccessDeniedException) when calling the GetParametersByPath operation: User: arn:aws:sts::111122223333:assumed-role/todo-asg-app-role/i-06d92077b24eeb1cc is not authorized to perform: ssm:GetParametersByPath on resource: arn:aws:ssm:ap-southeast-1:111122223333:parameter/todo because no identity-based policy allows the ssm:GetParametersByPath action
```

Máy app đọc được nhánh của mình, bị từ chối ở `/todo/lab`, và cũng bị từ chối khi hỏi cả `/todo`: quyền được kiểm trên đường dẫn được hỏi, nên không thể "hỏi rộng rồi lọc".

##### 3.6. Đổi thông báo không cần deploy

Ghi giá trị mới cho `notice`, rồi gọi `/api/info` mỗi 5 giây; ALB chia request cho hai máy nên cột đầu cho biết máy nào trả lời:

```
# 23:47:17
$ aws ssm put-parameter --name /todo/prod/notice --type String --value "Bảo trì lúc 02:00 sáng mai" --overwrite --query Version
2
23:47:18 +0s ip-10-0-11-11 Chào mừng tới todo API 16:46:46
23:47:23 +5s ip-10-0-11-11 Chào mừng tới todo API 16:46:46
23:47:28 +10s ip-10-0-10-143 Chào mừng tới todo API 16:46:46
23:47:34 +16s ip-10-0-11-11 Chào mừng tới todo API 16:46:46
23:47:39 +21s ip-10-0-11-11 Chào mừng tới todo API 16:46:46
23:47:44 +26s ip-10-0-10-143 Chào mừng tới todo API 16:46:46
23:47:50 +32s ip-10-0-10-143 Bảo trì lúc 02:00 sáng mai 16:47:46
23:47:55 +37s ip-10-0-11-11 Bảo trì lúc 02:00 sáng mai 16:47:46
```

Sau khoảng 30 giây, cả hai máy trả thông báo mới, ở lần đọc lại 16:47:46. Trường hợp xấu nhất là 60 giây, bằng chu kỳ đọc lại. Không có launch template mới, không thay máy.

`notice` giờ là phiên bản 2, khác giá trị trong code Terraform. Nhờ `ignore_changes`, `terraform plan` của `infra/config` không đòi ghi đè:

```
No changes. Your infrastructure matches the configuration.
```

#### 4. Secrets Manager

Bài 28 đã dùng loại secret do RDS tạo và quản lý. Phần này tự tạo một secret cho một token gọi webhook giả định, để xem những gì Secrets Manager làm với secret của bạn.

##### 4.1. Tạo secret

Secrets Manager có sẵn API sinh chuỗi ngẫu nhiên, nên không cần tự viết hay dùng công cụ ngoài để tạo mật khẩu:

```
$ aws secretsmanager get-random-password --password-length 24 --exclude-punctuation --query RandomPassword --output text
QxeiohLElNaP4gTsVx5FsCBF
```

Một secret thường là JSON chứa nhiều trường liên quan (URL và token, hoặc host, user và mật khẩu), để đọc một lần là đủ. Tôi sinh token vào biến shell rồi tạo secret; giá trị token không xuất hiện trên màn hình hay trong lịch sử lệnh:

```
$ TOKEN=$(aws secretsmanager get-random-password --password-length 32 --exclude-punctuation --query RandomPassword --output text)
$ aws secretsmanager create-secret --name todo/lab/webhook --description "Bài 34: token gửi webhook" --secret-string "{\"url\":\"https://hooks.example.com/todo\",\"token\":\"$TOKEN\"}" --tags Key=Project,Value=aws-lab
{
    "ARN": "arn:aws:secretsmanager:ap-southeast-1:111122223333:secret:todo/lab/webhook-G7N77H",
    "Name": "todo/lab/webhook",
    "VersionId": "c30c0010-defd-4907-b5a3-7dcedfb28add"
}
```

ARN có thêm hậu tố ngẫu nhiên `-G7N77H` sau tên. Nếu xoá secret rồi tạo lại cùng tên, ARN sẽ khác, nên policy cấp quyền theo ARN cũ không vô tình cho đọc secret mới. Khi viết IAM policy theo tên, dùng `secret:todo/lab/webhook-*`.

```
$ aws secretsmanager describe-secret --secret-id todo/lab/webhook --query "{Name:Name,KmsKeyId:KmsKeyId,Rotation:RotationEnabled,Versions:VersionIdsToStages}"
{
    "Name": "todo/lab/webhook",
    "KmsKeyId": null,
    "Rotation": null,
    "Versions": {
        "c30c0010-defd-4907-b5a3-7dcedfb28add": [
            "AWSCURRENT"
        ]
    }
}
```

`KmsKeyId: null` nghĩa là dùng key do AWS quản lý `aws/secretsmanager`. Secret mới có một phiên bản, gắn `AWSCURRENT`. Phần `--query` của lệnh dưới đặt tên `Keys` cho trường `SecretString`; tôi thay token bằng `<32 ký tự ngẫu nhiên>` trước khi đưa vào bài:

```
$ aws secretsmanager get-secret-value --secret-id todo/lab/webhook --query "{Stages:VersionStages,Keys:SecretString}"
{
    "Stages": [
        "AWSCURRENT"
    ],
    "Keys": "{\"url\":\"https://hooks.example.com/todo\",\"token\":\"<32 ký tự ngẫu nhiên>\"}"
}
```

##### 4.2. Phiên bản và staging label

Ghi giá trị mới bằng `put-secret-value`. Khác Parameter Store (phiên bản đánh số tăng dần), Secrets Manager đặt **staging label** lên phiên bản: phiên bản mới nhận `AWSCURRENT`, phiên bản cũ chuyển sang `AWSPREVIOUS`.

```
$ TOKEN=$(aws secretsmanager get-random-password --password-length 32 --exclude-punctuation --query RandomPassword --output text)
$ aws secretsmanager put-secret-value --secret-id todo/lab/webhook --secret-string "{\"url\":\"https://hooks.example.com/todo\",\"token\":\"$TOKEN\"}" --query VersionStages
[
    "AWSCURRENT"
]

$ aws secretsmanager list-secret-version-ids --secret-id todo/lab/webhook --query "Versions[].{Id:VersionId,Stages:join(',',VersionStages),Created:CreatedDate}" --output table
---------------------------------------------------------------------------------------------
|                                   ListSecretVersionIds                                    |
+-----------------------------------+----------------------------------------+--------------+
|              Created              |                  Id                    |   Stages     |
+-----------------------------------+----------------------------------------+--------------+
|  2026-12-13T23:39:14.770000+07:00 |  74723320-4fb3-4b87-88c8-eca4105bb955  |  AWSCURRENT  |
|  2026-12-13T23:39:03.864000+07:00 |  c30c0010-defd-4907-b5a3-7dcedfb28add  |  AWSPREVIOUS |
+-----------------------------------+----------------------------------------+--------------+

$ aws secretsmanager get-secret-value --secret-id todo/lab/webhook --version-stage AWSPREVIOUS --query "{Version:VersionId,Stages:VersionStages}"
{
    "Version": "c30c0010-defd-4907-b5a3-7dcedfb28add",
    "Stages": [
        "AWSPREVIOUS"
    ]
}
```

`AWSPREVIOUS` hữu ích khi đổi token: trong lúc phía bên kia chưa nhận token mới, app có thể thử lại bằng token cũ. Một secret giữ tối đa 100 phiên bản; phiên bản không còn label nào bị xoá khi vượt con số đó (trừ phiên bản tạo chưa đầy 24 giờ). Tab **Versions** trên console:

![Tab Versions của secret: hai phiên bản, AWSCURRENT và AWSPREVIOUS](/assets/images/post_257/console-03-secret-versions.jpg)

##### 4.3. Đọc secret qua Parameter Store

Một số công cụ và thư viện chỉ biết đọc Parameter Store. Parameter Store có đường dẫn đặc biệt `/aws/reference/secretsmanager/<tên secret>` để đọc secret qua API của nó:

```
$ aws ssm get-parameter --name /aws/reference/secretsmanager/todo/lab/webhook --with-decryption --query "Parameter.{Name:Name,Type:Type,SourceResult:SourceResult}"
{
    "Name": "/aws/reference/secretsmanager/todo/lab/webhook",
    "Type": "SecureString",
    "SourceResult": "{\"ARN\":\"arn:aws:secretsmanager:ap-southeast-1:111122223333:secret:todo/lab/webhook-G7N77H\",\"name\":\"todo/lab/webhook\",\"versionId\":\"74723320-4fb3-4b87-88c8-eca4105bb955\",\"secretString\":\"{\\\"url\\\":\\\"https://hooks.example.com/todo\\\",\\\"token\\\":\\\"<32 ký tự ngẫu nhiên>\\\"}\",\"versionStages\":[\"AWSCURRENT\"],\"createdDate\":\"Dec 13, 2026, 4:39:14 PM\"}"
}

$ aws ssm get-parameter --name /aws/reference/secretsmanager/todo/lab/webhook --query "Parameter.Type"

aws: [ERROR]: An error occurred (ValidationException) when calling the GetParameter operation: WithDecryption flag must be True for retrieving a Secret Manager secret.

$ aws ssm get-parameters-by-path --path /aws/reference/secretsmanager --with-decryption

aws: [ERROR]: An error occurred (ValidationException) when calling the GetParametersByPath operation: The parameter doesn't meet the parameter name requirements. The parameter name must begin with a forward slash "/". It can't be prefixed with \"aws\" or \"ssm\" (case-insensitive). It must use only letters, numbers, or the following symbols: . (period), - (hyphen), _ (underscore). Special characters are not allowed. All sub-paths, if specified, must use the forward slash symbol "/". Valid example: /get/parameters2-/by1./path0_.
```

Ba điều rút ra: kết quả là secret thật (cùng `versionId` với `AWSCURRENT`), phải có `--with-decryption`, và chỉ đọc theo tên từng secret được, không liệt kê cả nhánh. Secret vẫn nằm ở Secrets Manager; Parameter Store chỉ chuyển tiếp yêu cầu, và người gọi vẫn cần quyền `secretsmanager:GetSecretValue` trên secret.

##### 4.4. Rotation

Rotation là lý do chính để chọn Secrets Manager. Có hai cách:

- **Managed rotation**: dịch vụ sở hữu secret tự đổi, không cần Lambda. Đây là cách Bài 28 dùng: RDS quản lý mật khẩu master, đổi 7 ngày một lần, app đọc lại secret khi kết nối bị từ chối.
- **Rotation bằng Lambda**: với secret của bạn (token của dịch vụ bên ngoài, mật khẩu của database không do RDS quản lý), bạn chỉ định một Lambda function. Secrets Manager gọi function đó bốn lần, mỗi lần một bước:
  1. `createSecret`: sinh giá trị mới, lưu thành phiên bản gắn `AWSPENDING`.
  2. `setSecret`: đổi mật khẩu hoặc token ở hệ thống đích thành giá trị `AWSPENDING`.
  3. `testSecret`: thử đăng nhập hoặc gọi hệ thống đích bằng `AWSPENDING`.
  4. `finishSecret`: chuyển `AWSCURRENT` sang phiên bản mới; phiên bản cũ nhận `AWSPREVIOUS`.

Tab **Rotation** của secret, bấm **Edit rotation**, cho thấy các phần cần điền: bật tự động, lịch (theo giờ, ngày, hoặc biểu thức lịch), cửa sổ thời gian, và Lambda function:

![Form Edit rotation configuration: Automatic rotation, Rotation schedule, Window duration, Lambda rotation function](/assets/images/post_257/console-04-rotation.jpg)

Lambda chưa được giới thiệu trong series nên tôi không bật rotation cho secret này. Điều cần nhớ cho đề thi: thấy "tự đổi mật khẩu RDS định kỳ" là Secrets Manager; Parameter Store không có rotation.

##### 4.5. Chép secret sang region khác

Khi app chạy ở nhiều region (như Global Tables ở Bài 33), mỗi region cần đọc secret ở gần nó, và vẫn đọc được khi region chính gặp sự cố. Secrets Manager chép secret sang region khác thành **replica secret**:

```
$ aws secretsmanager replicate-secret-to-regions --secret-id todo/lab/webhook --add-replica-regions Region=ap-northeast-1 --query ReplicationStatus
[
    {
        "Region": "ap-northeast-1",
        "KmsKeyId": "alias/aws/secretsmanager",
        "Status": "InProgress"
    }
]

$ aws secretsmanager describe-secret --secret-id todo/lab/webhook --query "ReplicationStatus[].{Region:Region,Status:Status,Kms:KmsKeyId}"
[
    {
        "Region": "ap-northeast-1",
        "Status": "InSync",
        "Kms": "alias/aws/secretsmanager"
    }
]

$ aws secretsmanager describe-secret --region ap-northeast-1 --secret-id todo/lab/webhook --query "{ARN:ARN,PrimaryRegion:PrimaryRegion}"
{
    "ARN": "arn:aws:secretsmanager:ap-northeast-1:111122223333:secret:todo/lab/webhook-G7N77H",
    "PrimaryRegion": "ap-southeast-1"
}

$ aws secretsmanager get-secret-value --region ap-northeast-1 --secret-id todo/lab/webhook --query "{Version:VersionId,Stages:VersionStages}"
{
    "Version": "74723320-4fb3-4b87-88c8-eca4105bb955",
    "Stages": [
        "AWSCURRENT"
    ]
}
```

Sau 8 giây, replica ở Tokyo đã `InSync`. ARN giống hệt bản chính, kể cả hậu tố `-G7N77H`, chỉ khác region; app ở mỗi region dùng cùng tên secret. Mỗi replica dùng một KMS key ở region của nó. Replica chỉ để đọc:

```
$ aws secretsmanager put-secret-value --region ap-northeast-1 --secret-id todo/lab/webhook --secret-string '{"url":"https://hooks.example.com/todo","token":"ghi-o-tokyo"}'

aws: [ERROR]: An error occurred (InvalidParameterException) when calling the PutSecretValue operation: Operation not permitted on a replica secret. Call must be made in primary secret's region.
```

Mọi thay đổi (kể cả rotation) làm ở bản chính rồi được chép sang. Nếu region chính gặp sự cố kéo dài, có thể **promote** replica thành secret độc lập để ghi được ở region kia.

##### 4.6. Xoá và khôi phục

Xoá nhầm một secret đang được app dùng có thể làm dừng cả hệ thống, nên Secrets Manager không xoá ngay mà đặt lịch xoá sau một **recovery window**:

```
$ aws secretsmanager delete-secret --secret-id todo/lab/webhook --recovery-window-in-days 7

aws: [ERROR]: An error occurred (InvalidParameterException) when calling the DeleteSecret operation: You can't delete secret arn:aws:secretsmanager:ap-southeast-1:111122223333:secret:todo/lab/webhook-G7N77H that still has replica regions [ap-northeast-1].

$ aws secretsmanager remove-regions-from-replication --secret-id todo/lab/webhook --remove-replica-regions ap-northeast-1 --query ReplicationStatus
[]

$ aws secretsmanager delete-secret --secret-id todo/lab/webhook --recovery-window-in-days 7 --query "{Name:Name,DeletionDate:DeletionDate}"
{
    "Name": "todo/lab/webhook",
    "DeletionDate": "2026-12-20T23:39:49.283000+07:00"
}

$ aws secretsmanager get-secret-value --secret-id todo/lab/webhook --query VersionStages

aws: [ERROR]: An error occurred (InvalidRequestException) when calling the GetSecretValue operation: You can't perform this operation on the secret because it was marked for deletion.

$ aws secretsmanager restore-secret --secret-id todo/lab/webhook --query Name
"todo/lab/webhook"

$ aws secretsmanager get-secret-value --secret-id todo/lab/webhook --query VersionStages
[
    "AWSCURRENT"
]
```

Diễn biến:

- Không xoá được bản chính khi còn replica; phải gỡ replica trước.
- Secret chờ xoá **không đọc được** ngay lập tức. Nếu app còn dùng nó, app lỗi ngay, không phải đợi tới ngày xoá. Đó chính là tín hiệu để phát hiện xoá nhầm trong recovery window: theo dõi lỗi của app, hoặc đặt CloudWatch alarm trên các lần gọi tới secret đang chờ xoá.
- `restore-secret` huỷ lịch xoá, secret dùng lại được bình thường.
- Secret đang chờ xoá không tính tiền.

Recovery window chỉ nhận từ 7 tới 30 ngày:

```
$ aws secretsmanager delete-secret --secret-id todo/lab/webhook --recovery-window-in-days 6

aws: [ERROR]: An error occurred (InvalidParameterException) when calling the DeleteSecret operation: The RecoveryWindowInDays value must be between 7 and 30 days (inclusive).

$ aws secretsmanager delete-secret --secret-id todo/lab/webhook --recovery-window-in-days 31

aws: [ERROR]: An error occurred (InvalidParameterException) when calling the DeleteSecret operation: The RecoveryWindowInDays value must be between 7 and 30 days (inclusive).
```

Một hệ quả cần biết: trong recovery window, tên secret vẫn bị giữ. Thử với một secret tạm:

```
$ aws secretsmanager create-secret --name todo/lab/name-test --secret-string x --query Name
"todo/lab/name-test"

$ aws secretsmanager delete-secret --secret-id todo/lab/name-test --recovery-window-in-days 7 --query Name
"todo/lab/name-test"

$ aws secretsmanager create-secret --name todo/lab/name-test --secret-string y --query Name

aws: [ERROR]: An error occurred (InvalidRequestException) when calling the CreateSecret operation: You can't create this secret because a secret with this name is already scheduled for deletion.

$ aws secretsmanager delete-secret --secret-id todo/lab/name-test --force-delete-without-recovery --query Name
"todo/lab/name-test"
```

Muốn xoá ngay (secret thử nghiệm, hoặc để dùng lại tên), dùng `--force-delete-without-recovery`; kể cả secret đang chờ xoá cũng xoá ngay được theo cách này. Secret bị xoá theo cách đó không lấy lại được.

#### 5. Kiểm tra

##### 5.1. Đọc lại cấu hình

| Thành phần | Cấu hình | Vì sao |
|---|---|---|
| Cây parameter | `/todo/prod/ddb_table`, `cors_origin`, `notice`, Standard, String | Cấu hình không bí mật, miễn phí, đọc cả nhánh một lần |
| Stack `infra/config` | Tạo parameter; `notice` có `ignore_changes` | Terraform tạo, người vận hành đổi nội dung |
| Quyền của app | `ssm:GetParametersByPath`, `GetParameter`, `GetParameters` trên `parameter/todo/prod` và `parameter/todo/prod/*` | Chỉ đọc nhánh của mình |
| Mạng | Interface endpoint `ssm` (cùng `ssmmessages`, `ec2messages`), private DNS | Máy app không có NAT vẫn gọi được SSM |
| App | `CONFIG_PATH=/todo/prod`; đọc lúc khởi động; đọc lại `NOTICE` mỗi 60 giây | Đổi thông báo không cần deploy |
| Secret thử nghiệm | `todo/lab/webhook`: JSON, `AWSCURRENT` và `AWSPREVIOUS`, replica ở Tokyo (đã gỡ) | Thử phiên bản, tham chiếu, replica, xoá và khôi phục |

##### 5.2. Chạy script kiểm tra

Script chạy trước khi xoá secret thử nghiệm:

```bash
#!/bin/bash
# Kiểm tra lab Bài 34. Dùng: DOMAIN=example.com bash check-34.sh
D=${DOMAIN:?đặt DOMAIN}; P=0; F=0
ok(){ echo "PASS  $1"; P=$((P+1)); }; no(){ echo "FAIL  $1"; F=$((F+1)); }

n=$(aws ssm get-parameters-by-path --path /todo/prod --query "length(Parameters)")
[ "$n" = 3 ] && ok "1. /todo/prod có 3 parameter" || no "1. /todo/prod: $n"

e=$(aws ec2 describe-vpc-endpoints --filters Name=service-name,Values=com.amazonaws.${AWS_REGION:-ap-southeast-1}.ssm --query "VpcEndpoints[0].[State,PrivateDnsEnabled]" --output text)
[ "$e" = "available	True" ] && ok "2. interface endpoint cho SSM, private DNS bật" || no "2. endpoint: $e"

r=$(aws iam get-role-policy --role-name todo-asg-app-role --policy-name todo-config --query "PolicyDocument.Statement[0].Resource" --output text)
case "$r" in *parameter/todo/prod*) case "$r" in *"parameter/*"*|*"parameter/todo/*"*) no "3. quyền quá rộng: $r";; *) ok "3. app chỉ đọc được /todo/prod";; esac;; *) no "3. policy: $r";; esac

info=$(curl -s https://todo.$D/api/info)
src=$(echo "$info" | python3 -c "import json,sys; print(json.load(sys.stdin)['config']['source'])")
[ "$src" = "parameter-store /todo/prod" ] && ok "4. app đọc cấu hình từ Parameter Store" || no "4. source: $src"

want=$(aws ssm get-parameter --name /todo/prod/notice --query Parameter.Value --output text)
got=$(echo "$info" | python3 -c "import json,sys; print(json.load(sys.stdin)['config']['notice'])")
[ "$got" = "$want" ] && ok "5. notice của app khớp Parameter Store ($want)" || no "5. notice: app '$got', PS '$want'"

id=$(curl -s -X POST https://todo.$D/api/todos -H "Content-Type: application/json" -d '{"title": "check-34"}' | python3 -c "import json,sys; print(json.load(sys.stdin)['id'])")
g=$(aws dynamodb get-item --table-name todos --key "{\"owner\":{\"S\":\"public\"},\"todo_id\":{\"S\":\"$id\"}}" --query "Item.title.S" --output text)
[ "$g" = check-34 ] && ok "6. app vẫn ghi vào bảng todos (tên bảng lấy từ Parameter Store)" || no "6. get-item: $g"

s=$(aws secretsmanager list-secret-version-ids --secret-id todo/lab/webhook --query "Versions[].VersionStages[]" --output text | tr '\t' '\n' | sort | tr '\n' ' ')
[ "$s" = "AWSCURRENT AWSPREVIOUS " ] && ok "7. secret có AWSCURRENT và AWSPREVIOUS" || no "7. stages: $s"

t=$(aws ssm get-parameter --name /aws/reference/secretsmanager/todo/lab/webhook --with-decryption --query Parameter.Type --output text)
[ "$t" = SecureString ] && ok "8. đọc secret qua Parameter Store (/aws/reference/secretsmanager)" || no "8. reference: $t"

echo "Kết quả: $P PASS, $F FAIL"
```

```
PASS  1. /todo/prod có 3 parameter
PASS  2. interface endpoint cho SSM, private DNS bật
PASS  3. app chỉ đọc được /todo/prod
PASS  4. app đọc cấu hình từ Parameter Store
PASS  5. notice của app khớp Parameter Store (Bảo trì lúc 02:00 sáng mai)
PASS  6. app vẫn ghi vào bảng todos (tên bảng lấy từ Parameter Store)
PASS  7. secret có AWSCURRENT và AWSPREVIOUS
PASS  8. đọc secret qua Parameter Store (/aws/reference/secretsmanager)
Kết quả: 8 PASS, 0 FAIL
```

#### Dọn tài nguyên

Xoá các parameter thử nghiệm dưới `/todo/lab` và secret thử nghiệm. Secret xoá ngay, không qua recovery window, vì không ai dùng nó:

```
$ aws ssm delete-parameters --names /todo/lab/page_size /todo/lab/allowed_types /todo/lab/webhook_token /todo/lab/base_ami /todo/lab/maintenance_note --query "{Deleted:DeletedParameters,Invalid:InvalidParameters}"
{
    "Deleted": [
        "/todo/lab/allowed_types",
        "/todo/lab/base_ami",
        "/todo/lab/maintenance_note",
        "/todo/lab/page_size",
        "/todo/lab/webhook_token"
    ],
    "Invalid": []
}

$ aws secretsmanager delete-secret --secret-id todo/lab/webhook --force-delete-without-recovery --query "{Name:Name,DeletionDate:DeletionDate}"
{
    "Name": "todo/lab/webhook",
    "DeletionDate": "2026-12-13T23:48:33.098000+07:00"
}

$ aws ssm get-parameters-by-path --path /todo --recursive --query "Parameters[].Name"
[
    "/todo/prod/cors_origin",
    "/todo/prod/ddb_table",
    "/todo/prod/notice"
]

$ aws secretsmanager list-secrets --query "SecretList[].Name"
[]
```

`bad_ami` không có trong danh sách vì nó chưa từng được tạo. Nhánh `/todo/prod`, stack `infra/config`, interface endpoint, ALB, máy app và CloudFront giữ lại cho Bài 35: ở đó ta thêm một SecureString mã hoá bằng key của riêng mình và xem app cần thêm quyền gì để đọc nó.

Nếu bạn dừng ở đây, xoá theo thứ tự: `infra/web`, `infra/asg`, `infra/config`, `infra/dynamodb`, rồi đặt `enable_ssm_endpoints = false` và apply lại `infra/network`.

#### Tóm tắt

- **Cấu hình** (tên bảng, thông báo) và **bí mật** (mật khẩu, token) cần mức bảo vệ khác nhau. Cấu hình hợp với Parameter Store; bí mật cần rotation hoặc chép sang region khác hợp với Secrets Manager.
- **Parameter Store** có ba kiểu: String, StringList, SecureString (mã hoá bằng KMS, mặc định `aws/ssm`). Tier **Standard** miễn phí, 4 KB, 10.000 parameter; **Advanced** 0,05 USD mỗi tháng, 8 KB, 100.000 parameter, có policy (Expiration, ExpirationNotification, NoChangeNotification), không hạ ngược về Standard được.
- Mỗi lần ghi đè tạo một **phiên bản**; **label** gắn tên vào một phiên bản và chuyển được, đọc bằng `tên:label` hoặc `tên:số`.
- Đặt tên theo cây `/<app>/<môi trường>/<tên>`, đọc bằng `GetParametersByPath`, cấp quyền IAM theo nhánh. `GetParametersByPath` được kiểm quyền trên đường dẫn được hỏi.
- **Parameter công khai** dưới `/aws/service/` cho AMI mới nhất, danh sách region. Data type `aws:ec2:image` kiểm tra AMI ID, bất đồng bộ.
- Throughput mặc định 40 lần mỗi giây cho cả account; higher throughput tính tiền theo số lần đọc.
- App trong subnet private cần **interface endpoint** để gọi SSM. App đọc cấu hình lúc khởi động và đọc lại định kỳ những giá trị đổi được an toàn.
- **Secrets Manager**: secret thường là JSON; ARN có hậu tố ngẫu nhiên; `get-random-password` sinh chuỗi ngẫu nhiên. Staging label `AWSCURRENT`, `AWSPREVIOUS`, `AWSPENDING`.
- **Rotation**: managed rotation (RDS, Bài 28) hoặc Lambda với bốn bước createSecret, setSecret, testSecret, finishSecret.
- **Replica secret** chép sang region khác, cùng tên và ARN (khác region), chỉ đọc, promote được.
- Xoá secret có **recovery window** 7 tới 30 ngày; trong lúc đó secret không đọc được, khôi phục được bằng `restore-secret`. Phải gỡ replica trước khi xoá.
- Parameter Store đọc được secret qua `/aws/reference/secretsmanager/<tên>`, bắt buộc `--with-decryption`.

#### Góc ôn thi SAA

| Đề nói | Nghĩ ngay tới |
|---|---|
| "Tự đổi mật khẩu RDS định kỳ, không sửa code" | **Secrets Manager** với rotation |
| "Lưu cấu hình, chi phí thấp nhất, không cần rotation" | **Parameter Store** Standard |
| "Lưu chuỗi bí mật đơn giản, mã hoá, không cần rotation, rẻ" | **Parameter Store SecureString** |
| "Cấu hình khác nhau cho dev và prod, mỗi môi trường chỉ đọc phần của mình" | Cây đường dẫn `/app/dev`, `/app/prod` + IAM theo đường dẫn |
| "Luôn dùng AMI Amazon Linux mới nhất trong launch template hoặc CloudFormation" | Parameter công khai `/aws/service/ami-amazon-linux-latest/...` |
| "Parameter lớn hơn 4 KB, hoặc cần tự hết hạn" | **Advanced tier** |
| "Lambda gọi Parameter Store rất nhiều, bị throttle" | Cache trong code, hoặc bật **higher throughput** |
| "App ở nhiều region cần cùng một secret, chịu được sự cố region" | **Replica secret** của Secrets Manager |
| "Xoá nhầm secret" | **restore-secret** trong recovery window (7 tới 30 ngày) |
| "Rotation cho secret không phải database của AWS" | **Lambda rotation function** (createSecret, setSecret, testSecret, finishSecret) |
| "EC2 trong subnet private không NAT cần đọc Parameter Store" | **Interface VPC endpoint** cho `ssm` |
| "Công cụ chỉ đọc Parameter Store nhưng secret ở Secrets Manager" | `/aws/reference/secretsmanager/<tên>` |

#### Câu hỏi ôn tập

**Câu 1.** Một công ty cần lưu mật khẩu của database PostgreSQL trên RDS và muốn mật khẩu tự đổi mỗi 30 ngày, app không phải sửa khi đổi. Giải pháp nào phù hợp?

- A. Parameter Store SecureString, kèm một EventBridge rule mỗi 30 ngày.
- B. Secrets Manager với rotation bật, app đọc secret lúc kết nối.
- C. Parameter Store Advanced tier với policy Expiration 30 ngày.
- D. Lưu mật khẩu trong biến môi trường của launch template, đổi bằng instance refresh.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Secrets Manager có rotation sẵn: với RDS, dịch vụ tự đổi mật khẩu ở cả database lẫn secret (managed rotation, Bài 28); app chỉ cần đọc lại secret (mục 4.4). A phải tự viết toàn bộ logic đổi mật khẩu. C chỉ xoá parameter khi hết hạn, không đổi mật khẩu. D để mật khẩu trong user data và phải thay máy mỗi lần đổi.
</details>

**Câu 2.** Một app có ba môi trường dev, staging, prod, mỗi môi trường chạy trên EC2 với IAM role riêng. Cấu hình lưu trong Parameter Store. Yêu cầu: máy prod không đọc được cấu hình của dev và ngược lại, và mỗi máy đọc cả cấu hình của mình bằng một lệnh. Cách nào đúng?

- A. Đặt tên `/app/dev/...`, `/app/staging/...`, `/app/prod/...`; mỗi role được `ssm:GetParametersByPath` và `ssm:GetParameter` trên nhánh của mình; app gọi `GetParametersByPath`.
- B. Đặt mọi parameter ở `/app/...`, cho mọi role đọc `/app/*`, app lọc theo tiền tố môi trường.
- C. Dùng ba account AWS khác nhau chỉ để tách cấu hình.
- D. Dùng Advanced tier cho prod.

<details markdown="1">
<summary>Đáp án</summary>

**A.** Cây đường dẫn cho phép đọc cả nhánh một lần và cấp quyền IAM theo nhánh (mục 2.4). Trong lab, máy prod bị từ chối khi đọc nhánh khác, và cả khi hỏi rộng hơn nhánh của mình (mục 3.5). B cho mọi máy đọc mọi cấu hình. C chạy được nhưng quá nặng cho yêu cầu này. D không liên quan đến phân quyền.
</details>

**Câu 3.** Một launch template phải luôn dùng AMI Amazon Linux 2023 mới nhất ở mọi region, không cần ai cập nhật AMI ID bằng tay. Cách nào đơn giản nhất?

- A. Viết Lambda tìm AMI mới mỗi ngày và cập nhật launch template.
- B. Tham chiếu parameter công khai `/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-x86_64` (hoặc arm64).
- C. Sao chép AMI sang mọi region và ghi ID vào một file trong S3.
- D. Dùng AMI ID của region `us-east-1` cho mọi region.

<details markdown="1">
<summary>Đáp án</summary>

**B.** AWS công bố AMI mới nhất dưới `/aws/service/ami-amazon-linux-latest/` ở mỗi region; Terraform, CloudFormation và launch template đều đọc được (mục 2.5). A và C là việc tự làm không cần thiết. D sai vì AMI ID khác nhau giữa các region.
</details>

**Câu 4.** Một kỹ sư lỡ xoá secret chứa thông tin đăng nhập của API bên ngoài bằng `delete-secret` với recovery window mặc định. App bắt đầu báo lỗi ngay. Cách khôi phục nhanh nhất?

- A. Tạo secret mới cùng tên với giá trị cũ.
- B. Gọi `restore-secret` trên secret đó.
- C. Đợi hết recovery window rồi khôi phục từ backup.
- D. Không làm được; secret đã bị xoá vĩnh viễn.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Trong recovery window (7 tới 30 ngày), secret không đọc được nhưng chưa mất; `restore-secret` đưa nó trở lại ngay (mục 4.6). A không làm được vì tên vẫn bị giữ trong recovery window, và dù làm được thì ARN mới khác ARN cũ. C sai: hết recovery window, secret bị xoá hẳn và không lấy lại được. D chỉ đúng nếu đã dùng `--force-delete-without-recovery`.
</details>

**Câu 5.** Một app Lambda chạy khoảng 500 lần mỗi giây. Mỗi lần chạy, nó gọi `GetParameter` để đọc ba giá trị cấu hình, và bắt đầu gặp lỗi throttle. Giá trị cấu hình hiếm khi đổi. Cách nào phù hợp nhất?

- A. Chuyển ba parameter sang Advanced tier.
- B. Cache giá trị trong bộ nhớ của Lambda và đọc lại sau một khoảng thời gian; nếu vẫn cần nhiều hơn thì bật higher throughput.
- C. Chuyển cấu hình sang Secrets Manager.
- D. Tạo ba bản sao parameter với tên khác nhau để chia tải.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Throughput mặc định là 40 lần mỗi giây cho cả account trong region; 500 lần chạy mỗi giây, mỗi lần ba lần đọc, vượt xa con số đó (mục 2.6). Cache làm số lần gọi giảm mạnh; higher throughput nâng giới hạn nhưng tính tiền theo số lần đọc. A không đổi throughput. C tốn 0,40 USD mỗi secret và cũng tính tiền mỗi lần gọi, không phải cách cho cấu hình thường. D không giúp vì giới hạn tính chung cho account.
</details>

Bài tiếp theo đi vào thứ nằm dưới mọi SecureString, secret và bucket mã hoá từ đầu series: **AWS KMS**. Ta tạo một customer managed key, viết key policy, mã hoá và giải mã trực tiếp, thử envelope encryption cho dữ liệu lớn, rồi mã hoá một parameter của todo API bằng key đó và xem app cần thêm quyền gì để đọc nó.
