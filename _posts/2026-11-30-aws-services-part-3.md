---
layout: post
title:  "226. AWS cho backend developer (Bài 3: Bộ đồ nghề: AWS CLI, SDK Python và Terraform)."
date:   2026-11-30 08:20:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, CLI, Terraform, Python]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 3
---
Console rất tốt để học: bạn nhìn thấy mọi tham số. Nhưng ở công ty, không ai tạo hạ tầng bằng cách bấm chuột. Bấm xong không ai nhớ đã bấm gì, không review được, không lặp lại được cho môi trường thứ hai. Công việc thật cần ba công cụ khác:

- **AWS CLI**: gõ lệnh trong terminal để xem và thay đổi tài nguyên.
- **SDK** (ở đây là `boto3` cho Python): để code backend gọi AWS.
- **Terraform**: mô tả hạ tầng bằng file, chạy một lệnh để tạo đúng như mô tả, một lệnh khác để xoá sạch.

Bài này cài cả ba, cho chúng đăng nhập bằng user IAM Identity Center tạo ở Bài 2 (không dùng access key nào), rồi tạo lại budget của Bài 2 bằng CLI và bằng Terraform. Từ bài sau, mọi lab đều có phần CLI và Terraform, nên đây là bài nền.

> **Trong bài này**
> - Bạn sẽ làm được: lệnh `aws` đăng nhập bằng SSO; đọc được cấu trúc mọi lệnh AWS CLI và lọc output bằng `--query`; script Python gọi AWS; một dự án Terraform tạo, sửa, xoá budget.
> - Lab: 45–60 phút. Chi phí: 0 đồng (budget miễn phí, và cuối bài ta xoá nó).
> - Đề thi SAA-C03: D1 (credential tạm thời, không nhúng access key vào code), nền cho mọi lab.

> **Thuật ngữ trong bài**
> - **Profile**: một bộ cấu hình có tên trong file `~/.aws/config`: đăng nhập kiểu gì, vào tài khoản nào, Region nào.
> - **Credential**: "giấy tờ" để AWS biết bạn là ai, gồm access key ID, secret key, và với credential tạm thời thì thêm session token.
> - **SDK**: thư viện để gọi AWS từ code. Python dùng `boto3`.
> - **Terraform provider**: plugin giúp Terraform nói chuyện với một nền tảng. Ta dùng provider `hashicorp/aws`.
> - **State**: file Terraform ghi lại những gì nó đã tạo, để lần sau biết cần thêm, sửa hay xoá gì.

#### 1. Cài AWS CLI

Dùng **AWS CLI phiên bản 2**. Bản 1 đã cũ và không hỗ trợ đăng nhập SSO đầy đủ.

| Hệ điều hành | Cách cài |
|---|---|
| macOS | `brew install awscli`, hoặc file `.pkg` từ trang AWS |
| Linux | Tải file zip từ trang AWS, giải nén, chạy `sudo ./aws/install` |
| Windows | Tải file `.msi` từ trang AWS và chạy |

Hướng dẫn chi tiết cho từng hệ điều hành ở trang [Install AWS CLI](https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html). Kiểm tra:

```bash
aws --version
```
```
aws-cli/2.43.3 Python/3.15.2 Darwin/25.6.0 source/arm64
```

Không muốn cài gì? Console có sẵn **CloudShell** (biểu tượng terminal ở thanh trên cùng, hoặc góc trái dưới): một terminal chạy trong trình duyệt, cài sẵn AWS CLI, tự đăng nhập bằng danh tính bạn đang dùng trên console. Tiện để thử nhanh, nhưng lab của series cần chạy Terraform và Docker trên máy bạn, nên vẫn nên cài CLI.

#### 2. Cho CLI đăng nhập bằng IAM Identity Center

Ở Bài 2, trong access portal có link **Access keys** hiện credential tạm thời để dán vào terminal. Cách đó chạy được, nhưng vài giờ lại phải dán lại. Cách tốt hơn là để CLI tự đăng nhập qua SSO.

Cần hai thông tin, đều nằm ở **IAM Identity Center → Dashboard → Settings summary**:

- **AWS access portal URL**, ví dụ `https://my-lab.awsapps.com/start`.
- **Region** của Identity Center, ở đây là `ap-southeast-1`.

Chạy lệnh cấu hình, trả lời từng câu hỏi:

```bash
aws configure sso
```
```
SSO session name (Recommended): my-sso
SSO start URL [None]: https://my-lab.awsapps.com/start
SSO region [None]: ap-southeast-1
SSO registration scopes [sso:account:access]:
Attempting to open your default browser.
If the browser does not open, open the following URL:

https://oidc.ap-southeast-1.amazonaws.com/authorize?...

The only AWS account available to you is: 111122223333
Using the account ID 111122223333
The only role available to you is: AdministratorAccess
Using the role name "AdministratorAccess"
Default client Region [None]: ap-southeast-1
CLI default output format (json if not specified) [None]: json
Profile name [AdministratorAccess-111122223333]: admin
```

Giữa chừng, trình duyệt mở trang đăng nhập access portal. Đăng nhập (mật khẩu + MFA) rồi bấm **Allow access** để cho phép AWS CLI dùng phiên đăng nhập này. Nếu bạn được gán nhiều tài khoản hoặc nhiều permission set, CLI sẽ cho chọn từ danh sách.

Kết quả là file `~/.aws/config` có hai khối:

```ini
[profile admin]
sso_session = my-sso
sso_account_id = 111122223333
sso_role_name = AdministratorAccess
region = ap-southeast-1
output = json

[sso-session my-sso]
sso_start_url = https://my-lab.awsapps.com/start
sso_region = ap-southeast-1
sso_registration_scopes = sso:account:access
```

| Dòng | Nghĩa là gì |
|---|---|
| `[sso-session my-sso]` | Một **phiên đăng nhập SSO**. Nhiều profile có thể dùng chung một phiên: đăng nhập một lần, dùng được nhiều tài khoản và nhiều quyền |
| `sso_start_url` | URL access portal |
| `sso_region` | Region của **Identity Center**. Không liên quan đến Region bạn tạo tài nguyên |
| `sso_registration_scopes` | Quyền mà CLI xin từ Identity Center. `sso:account:access` là "được lấy credential vào tài khoản AWS". Giữ mặc định |
| `[profile admin]` | Một **profile** tên `admin` |
| `sso_account_id`, `sso_role_name` | Vào tài khoản nào, bằng permission set nào |
| `region` | Region mặc định cho lệnh dùng profile này |
| `output` | Định dạng output mặc định: `json`, `table`, `text` hoặc `yaml` |

**Mỗi ngày làm việc**, khi phiên hết hạn (bằng *session duration* của permission set, ở Bài 2 là 4 giờ):

```bash
aws sso login --profile admin
```

Trình duyệt mở ra, bạn xác nhận là xong. CLI lưu token vào `~/.aws/sso/cache/` và tự đổi token đó lấy credential tạm thời mỗi khi cần. Không có access key nào được ghi ra đĩa lâu dài. Muốn đăng xuất: `aws sso logout`.

Để khỏi gõ `--profile admin` sau mỗi lệnh, đặt biến môi trường cho cả phiên terminal:

```bash
export AWS_PROFILE=admin
```

#### 3. Kiểm tra: "tôi là ai?"

Lệnh đầu tiên nên chạy mỗi khi mở terminal làm việc với AWS:

```bash
aws sts get-caller-identity
```
```json
{
    "UserId": "AROAEXAMPLEROLEID12345:an.dev",
    "Account": "111122223333",
    "Arn": "arn:aws:sts::111122223333:assumed-role/AWSReservedSSO_AdministratorAccess_1a2b3c4d5e6f7a8b/an.dev"
}
```

Đọc output:

- `Account`: bạn đang làm việc trên tài khoản nào. Ở công ty có nhiều tài khoản (dev, prod), lệnh này giúp bạn không chạy nhầm lệnh xoá trên production.
- `Arn`: `assumed-role/AWSReservedSSO_AdministratorAccess_.../an.dev` nghĩa là bạn đang **mượn một role** tên `AWSReservedSSO_AdministratorAccess_...`. Đó là role mà Identity Center tự tạo khi bạn gán permission set ở Bài 2, và phiên này đứng tên `an.dev`. Bài 6 sẽ giải thích "mượn role" (assume role) kỹ hơn.

Lệnh thứ hai cho biết CLI lấy cấu hình từ đâu:

```bash
aws configure list
```
```
NAME       : VALUE                    : TYPE             : LOCATION
profile    : admin                    : env              : ['AWS_PROFILE', 'AWS_DEFAULT_PROFILE']
access_key : ****************UIXA     : sso              :
secret_key : ****************UNA9     : sso              :
region     : ap-southeast-1           : config-file      : ~/.aws/config
```

Profile đến từ biến môi trường (`env`), credential đến từ SSO (`sso`), Region đến từ file config.

#### 4. Đọc được mọi lệnh AWS CLI

Mọi lệnh có cùng một khuôn:

```
aws <service> <thao-tác> [tham số của thao tác] [tham số chung]
```

Ví dụ `aws ec2 describe-availability-zones`: service `ec2`, thao tác `describe-availability-zones`. Tên thao tác chính là tên API của AWS viết kiểu `chu-thuong-gach-noi`: API `DescribeAvailabilityZones` thành `describe-availability-zones`. Biết điều này, đọc tài liệu API là đoán được lệnh CLI.

Các **tham số chung** dùng được với mọi lệnh:

| Tham số | Nghĩa là gì | Ví dụ |
|---|---|---|
| `--profile` | Dùng profile nào | `--profile admin` |
| `--region` | Ghi đè Region của profile cho riêng lệnh này | `--region ap-northeast-1` |
| `--output` | Định dạng output | `json`, `table`, `text`, `yaml` |
| `--query` | Lọc và chọn trường trong output (cú pháp JMESPath) | `--query 'Regions[].RegionName'` |
| `--no-cli-pager` | Không mở output trong `less` | Hữu ích trong script |
| `--debug` | In mọi chi tiết, kể cả request HTTP gửi tới AWS | Khi lệnh lỗi mà không rõ vì sao |

Thử với Bài 1: Singapore có những AZ nào?

```bash
aws ec2 describe-availability-zones \
  --query 'AvailabilityZones[].[ZoneName,ZoneId,State]' --output table
```
```
-----------------------------------------------
|          DescribeAvailabilityZones          |
+-----------------+-------------+-------------+
|  ap-southeast-1a|  apse1-az1  |  available  |
|  ap-southeast-1b|  apse1-az2  |  available  |
|  ap-southeast-1c|  apse1-az3  |  available  |
+-----------------+-------------+-------------+
```

Có hai cột tên AZ: **ZoneName** (`ap-southeast-1a`) và **ZoneId** (`apse1-az1`). AWS có thể ánh xạ tên AZ khác nhau cho mỗi tài khoản: `ap-southeast-1a` của bạn và của người khác có thể là hai data center khác nhau. ZoneId thì giống nhau ở mọi tài khoản. Khi cần phối hợp hai tài khoản (ví dụ đặt hai hệ thống cùng một AZ để giảm độ trễ), hãy dùng ZoneId.

Bỏ `--query` đi để xem toàn bộ dữ liệu gốc của AZ đầu tiên:

```bash
aws ec2 describe-availability-zones --query 'AvailabilityZones[0]'
```
```json
{
    "OptInStatus": "opt-in-not-required",
    "Messages": [],
    "RegionName": "ap-southeast-1",
    "ZoneName": "ap-southeast-1a",
    "ZoneId": "apse1-az1",
    "GroupName": "ap-southeast-1-zg-1",
    "NetworkBorderGroup": "ap-southeast-1",
    "ZoneType": "availability-zone",
    "GroupLongName": "Asia Pacific (Singapore) 1",
    "Geography": [
        {
            "Name": "Singapore"
        }
    ],
    "SubGeography": [],
    "State": "available"
}
```

Cùng câu hỏi cho Tokyo, chỉ cần thêm `--region`, và dùng `--output text` để lấy giá trị thô, tiện cho script:

```bash
aws ec2 describe-availability-zones --region ap-northeast-1 \
  --query 'AvailabilityZones[].ZoneName' --output text
```
```
ap-northeast-1a	ap-northeast-1c	ap-northeast-1d
```

Tokyo không có `ap-northeast-1b` cho tài khoản này. Tên AZ không phải lúc nào cũng liên tục, nên đừng ghi cứng `a`, `b`, `c` trong code hay Terraform. Bài 8 sẽ lấy danh sách AZ bằng code.

Tài khoản của bạn đang bật bao nhiêu Region?

```bash
aws ec2 describe-regions --query 'length(Regions)'
aws ec2 describe-regions --all-regions --query 'length(Regions)'
aws ec2 describe-regions --all-regions \
  --query "Regions[?OptInStatus=='not-opted-in'].RegionName" --output text
```
```
17
34
ap-south-2	eu-south-1	eu-south-2	me-central-1	il-central-1	ap-east-2	mx-central-1	eu-central-2	af-south-1	me-south-1	ap-east-1	ca-west-1	ap-southeast-3	ap-southeast-4	ap-southeast-5	ap-southeast-6	ap-southeast-7
```

AWS có 34 Region (khi viết bài), nhưng chỉ 17 Region được bật sẵn. Các Region mới hơn là **opt-in**: phải bật tay ở trang Account thì mới dùng được. Đây cũng là một lớp bảo vệ: kẻ xấu có credential của bạn không tạo được máy ở Region bạn chưa bật.

**`--query` trong 5 dòng.** Output của CLI là JSON, `--query` chọn phần bạn cần:

| Biểu thức | Lấy gì |
|---|---|
| `Regions` | Cả mảng `Regions` |
| `Regions[0]` | Phần tử đầu tiên |
| `Regions[].RegionName` | Trường `RegionName` của mọi phần tử |
| `Regions[].[RegionName,OptInStatus]` | Nhiều trường, mỗi phần tử thành một dòng |
| `Regions[?OptInStatus=='not-opted-in']` | Lọc phần tử theo điều kiện |
| `length(Regions)` | Đếm |

Không nhớ tham số của lệnh nào? Gõ `aws ec2 describe-instances help`. Hoặc bật chế độ gợi ý tương tác: `aws ec2 describe-instances --cli-auto-prompt`.

#### 5. CLI tìm credential ở đâu

Bạn chưa hề gõ access key nào, vậy CLI lấy credential ở đâu? Nó đi qua một danh sách theo thứ tự, gọi là **credential provider chain**, và dừng ở chỗ đầu tiên tìm thấy:

![Thứ tự tìm credential: 1 tham số dòng lệnh, 2 biến môi trường, 3 profile trong ~/.aws/config (SSO), 4 file ~/.aws/credentials, 5 container credentials của ECS, 6 instance metadata của EC2]({{ site.baseurl }}/assets/images/post_226/credential-chain.svg)

Trên máy bạn, CLI dừng ở bước 3: profile SSO. Khi todo API chạy trên EC2 (Bài 13), nó dừng ở bước 6: role gắn vào máy. Khi chạy trên ECS (Bài 39), dừng ở bước 5: task role. **Code không cần sửa gì**, chỉ môi trường thay đổi. Đó là lý do không bao giờ cần, và không bao giờ nên, ghi access key vào code hay file `.env`.

Lỗi hay gặp: còn sót biến `AWS_ACCESS_KEY_ID` trong terminal từ lần thử trước. Biến môi trường (bước 2) đứng trước profile (bước 3), nên CLI dùng key cũ đó thay vì profile bạn muốn. `aws configure list` sẽ cho thấy cột TYPE là `env`.

#### 6. Gọi AWS từ code Python

Tạo môi trường ảo Python và cài `boto3`:

```bash
mkdir -p ~/aws-todo/scripts && cd ~/aws-todo/scripts
python3 -m venv .venv
.venv/bin/pip install boto3
```

Tạo file `whoami.py`:

```python
import boto3

# boto3 tự tìm credentials theo credential chain: biến môi trường, profile, role của máy...
session = boto3.Session()
print("Region:", session.region_name)

sts = session.client("sts")
me = sts.get_caller_identity()
print("Account:", me["Account"])
print("ARN:", me["Arn"])

ec2 = session.client("ec2")
zones = ec2.describe_availability_zones()["AvailabilityZones"]
for z in zones:
    print(f'{z["ZoneName"]}  ({z["ZoneId"]})  {z["State"]}')
```

Chạy:

```bash
export AWS_PROFILE=admin
.venv/bin/python whoami.py
```
```
Region: ap-southeast-1
Account: 111122223333
ARN: arn:aws:sts::111122223333:assumed-role/AWSReservedSSO_AdministratorAccess_1a2b3c4d5e6f7a8b/an.dev
ap-southeast-1a  (apse1-az1)  available
ap-southeast-1b  (apse1-az2)  available
ap-southeast-1c  (apse1-az3)  available
```

Vài điều cần để ý:

- Code **không có** access key, Region hay tên profile nào. `boto3.Session()` tự đi theo credential chain ở mục 5, giống hệt CLI.
- `session.client("sts")` tạo một **client** cho service STS. Tên hàm là tên API viết kiểu `snake_case`: `GetCallerIdentity` thành `get_caller_identity`, `DescribeAvailabilityZones` thành `describe_availability_zones`. Biết lệnh CLI là đoán được hàm boto3, và ngược lại.
- Kết quả trả về là `dict` Python, cùng cấu trúc với JSON của CLI.

Hai lỗi bạn sẽ gặp sớm hay muộn:

```bash
AWS_PROFILE=khong-ton-tai .venv/bin/python whoami.py
```
```
botocore.exceptions.ProfileNotFound: The config profile (khong-ton-tai) could not be found
```

```
botocore.exceptions.NoCredentialsError: Unable to locate credentials
```

Lỗi thứ hai nghĩa là boto3 đã đi hết credential chain mà không tìm thấy gì: chưa `aws sso login`, quên `export AWS_PROFILE`, hoặc trên EC2 thì máy chưa được gắn role. Nếu phiên SSO đã hết hạn, bạn sẽ thấy lỗi nhắc chạy lại `aws sso login`.

#### 7. Terraform: hạ tầng là code

Trước khi viết dòng Terraform đầu tiên, hiểu cách nó làm việc:

![Terraform so sánh code (trạng thái mong muốn) với file state (những gì nó đã tạo) và AWS (trạng thái thật), rồi gọi API để làm cho AWS giống code; init tải provider, plan in ra thay đổi, apply thực hiện, destroy xoá mọi thứ trong state]({{ site.baseurl }}/assets/images/post_226/terraform-flow.svg)

Ý tưởng cốt lõi: bạn **không** viết "tạo budget, rồi sửa budget". Bạn viết "tôi muốn có một budget 5 USD". Terraform tự tính phải làm gì để AWS giống như vậy: chưa có thì tạo, có rồi mà khác thì sửa, có mà bạn đã xoá khỏi code thì xoá.

**Cài Terraform:**

| Hệ điều hành | Cách cài |
|---|---|
| macOS | `brew install hashicorp/tap/terraform` |
| Linux (Ubuntu) | Thêm apt repository của HashiCorp rồi `sudo apt install terraform` |
| Windows | `winget install Hashicorp.Terraform`, hoặc tải file zip |

Chi tiết ở trang [Install Terraform](https://developer.hashicorp.com/terraform/install). Kiểm tra:

```bash
terraform version
```
```
Terraform v1.17.3
on darwin_arm64
```

**Tạo dự án.** Mỗi lab của series có một thư mục Terraform riêng trong `~/aws-todo/infra/`. Bài này là `00-budget`:

```
~/aws-todo/infra/00-budget/
├── versions.tf        # phiên bản Terraform và provider
├── providers.tf       # cấu hình provider AWS
├── variables.tf       # các biến đầu vào
├── main.tf            # tài nguyên cần tạo
├── outputs.tf         # giá trị in ra sau khi tạo
└── terraform.tfvars   # giá trị của biến cho máy bạn
```

Terraform đọc **mọi file `.tf`** trong thư mục như một khối. Chia file chỉ để con người dễ đọc; tên file không có ý nghĩa gì với Terraform.

`versions.tf`:

```hcl
terraform {
  required_version = ">= 1.10"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }
}
```

- `required_version`: phiên bản Terraform tối thiểu.
- `required_providers`: dùng provider `aws` của HashiCorp, phiên bản `~> 6.0`, nghĩa là mọi bản 6.x (6.0, 6.1, ... 6.75) nhưng không lên 7.0. Bản major mới có thể đổi cú pháp, nên khoá lại.

`providers.tf`:

```hcl
provider "aws" {
  region  = var.region
  profile = var.aws_profile

  # Mọi tài nguyên Terraform tạo ra đều tự mang các tag này.
  default_tags {
    tags = {
      Project   = "aws-lab"
      ManagedBy = "terraform"
    }
  }
}
```

- `region`, `profile`: giống `--region`, `--profile` của CLI. Terraform cũng đi theo credential chain ở mục 5. Ở đây ghi rõ profile cho dễ hiểu; trong CI/CD (Bài 49), ta sẽ bỏ dòng `profile` để Terraform dùng credential của môi trường CI.
- `default_tags`: mọi tài nguyên tạo bởi provider này tự động mang hai tag `Project=aws-lab` và `ManagedBy=terraform`. Không phải nhớ gắn tag cho từng tài nguyên.

`variables.tf`:

```hcl
variable "region" {
  description = "Region mặc định cho mọi tài nguyên"
  type        = string
  default     = "ap-southeast-1"
}

variable "aws_profile" {
  description = "Profile trong ~/.aws/config, đăng nhập bằng aws sso login"
  type        = string
  default     = "admin"
}

variable "monthly_limit_usd" {
  description = "Ngưỡng chi phí mỗi tháng (USD)"
  type        = number
  default     = 5
}

variable "alert_email" {
  description = "Email nhận cảnh báo chi phí"
  type        = string
}
```

Mỗi `variable` là một tham số đầu vào: có mô tả, kiểu dữ liệu, giá trị mặc định. `alert_email` không có `default` nên **bắt buộc** phải truyền vào. Ta truyền bằng file `terraform.tfvars`, file mà Terraform tự đọc:

```hcl
alert_email = "you@example.com"
```

`main.tf`:

```hcl
# Ai đang chạy Terraform? (đọc, không tạo gì)
data "aws_caller_identity" "me" {}

resource "aws_budgets_budget" "lab" {
  name         = "aws-lab-monthly-tf"
  budget_type  = "COST"
  limit_amount = var.monthly_limit_usd
  limit_unit   = "USD"
  time_unit    = "MONTHLY"

  # Cảnh báo 1: chi phí thực tế vượt 80%
  notification {
    comparison_operator        = "GREATER_THAN"
    threshold                  = 80
    threshold_type             = "PERCENTAGE"
    notification_type          = "ACTUAL"
    subscriber_email_addresses = [var.alert_email]
  }

  # Cảnh báo 2: dự báo cuối tháng vượt 100%
  notification {
    comparison_operator        = "GREATER_THAN"
    threshold                  = 100
    threshold_type             = "PERCENTAGE"
    notification_type          = "FORECASTED"
    subscriber_email_addresses = [var.alert_email]
  }
}
```

Hai khối chính trong mọi dự án Terraform:

- `data "loại" "tên"`: **đọc** thông tin có sẵn, không tạo gì. `aws_caller_identity` tương đương `aws sts get-caller-identity`.
- `resource "loại" "tên"`: một tài nguyên Terraform **quản lý**: tạo, sửa, xoá. `aws_budgets_budget` là budget. Cặp `"aws_budgets_budget" "lab"` là địa chỉ của nó trong Terraform: `aws_budgets_budget.lab`.

Đặt cạnh form của Bài 2, các tham số khớp từng ô:

| Trong Terraform | Trên console (Bài 2) |
|---|---|
| `budget_type = "COST"` | Budget type: Cost budget |
| `limit_amount`, `limit_unit` | Budgeted amount (USD) |
| `time_unit = "MONTHLY"` | Period: Monthly |
| `notification { ... }` | Một alert threshold |
| `notification_type = "ACTUAL"` / `"FORECASTED"` | Trigger: Actual / Forecasted |
| `threshold`, `threshold_type = "PERCENTAGE"` | Threshold, % of budgeted amount |
| `subscriber_email_addresses` | Email recipients |

Muốn biết một resource có những tham số nào, mở trang của nó trên [Terraform Registry](https://registry.terraform.io/providers/hashicorp/aws/latest/docs), ví dụ tìm `aws_budgets_budget`. Mỗi tham số có mô tả, có ghi bắt buộc hay tuỳ chọn.

`outputs.tf`:

```hcl
output "account_id" {
  value = data.aws_caller_identity.me.account_id
}

output "budget_name" {
  value = aws_budgets_budget.lab.name
}
```

**`terraform init`**: tải provider về thư mục `.terraform/`, ghi phiên bản chính xác vào `.terraform.lock.hcl`:

```bash
cd ~/aws-todo/infra/00-budget
terraform init
```
```
Initializing the backend...

Initializing provider plugins...
- Finding hashicorp/aws versions matching "~> 6.0"...
- Installing hashicorp/aws v6.75.0...
- Installed hashicorp/aws v6.75.0 (signed by HashiCorp)

Terraform has created a lock file .terraform.lock.hcl to record the provider
selections it made above. Include this file in your version control repository
so that Terraform can guarantee to make the same selections by default when
you run "terraform init" in the future.

Terraform has been successfully initialized!

You may now begin working with Terraform. Try running "terraform plan" to see
any changes that are required for your infrastructure. All Terraform commands
should now work.
```

**`terraform plan`**: so sánh, in ra sẽ làm gì. Lệnh này **chưa thay đổi gì** trên AWS:

```bash
terraform plan -out=tfplan
```

<details markdown="1">
<summary>Output của terraform plan</summary>

```
data.aws_caller_identity.me: Reading...
data.aws_caller_identity.me: Read complete after 0s [id=111122223333]

Terraform used the selected providers to generate the following execution
plan. Resource actions are indicated with the following symbols:
  + create

Terraform will perform the following actions:

  # aws_budgets_budget.lab will be created
  + resource "aws_budgets_budget" "lab" {
      + account_id        = (known after apply)
      + arn               = (known after apply)
      + budget_type       = "COST"
      + id                = (known after apply)
      + limit_amount      = "5"
      + limit_unit        = "USD"
      + name              = "aws-lab-monthly-tf"
      + name_prefix       = (known after apply)
      + tags_all          = {
          + "ManagedBy" = "terraform"
          + "Project"   = "aws-lab"
        }
      + time_period_end   = "2087-06-15_00:00"
      + time_period_start = (known after apply)
      + time_unit         = "MONTHLY"

      + cost_filter (known after apply)

      + cost_types (known after apply)

      + notification {
          + comparison_operator        = "GREATER_THAN"
          + notification_type          = "ACTUAL"
          + subscriber_email_addresses = [
              + "you@example.com",
            ]
          + subscriber_sns_topic_arns  = []
          + threshold                  = 80
          + threshold_type             = "PERCENTAGE"
        }
      + notification {
          + comparison_operator        = "GREATER_THAN"
          + notification_type          = "FORECASTED"
          + subscriber_email_addresses = [
              + "you@example.com",
            ]
          + subscriber_sns_topic_arns  = []
          + threshold                  = 100
          + threshold_type             = "PERCENTAGE"
        }
    }

Plan: 1 to add, 0 to change, 0 to destroy.

Changes to Outputs:
  + account_id  = "111122223333"
  + budget_name = "aws-lab-monthly-tf"

─────────────────────────────────────────────────────────────────────────────

Saved the plan to: tfplan

To perform exactly these actions, run the following command to apply:
    terraform apply "tfplan"
```
</details>

Đọc plan: dấu `+` là sẽ tạo. `(known after apply)` là giá trị chỉ biết sau khi AWS tạo xong, ví dụ ARN. `tags_all` cho thấy `default_tags` đã được áp dụng. Dòng quan trọng nhất là dòng tóm tắt: **`Plan: 1 to add, 0 to change, 0 to destroy.`** Luôn đọc dòng này trước khi apply. Một plan có `destroy` mà bạn không chờ đợi là dấu hiệu dừng lại.

`-out=tfplan` lưu plan vào file, để bước apply làm **đúng** những gì bạn vừa đọc, không tính lại.

**`terraform apply`**:

```bash
terraform apply tfplan
```
```
aws_budgets_budget.lab: Creating...
aws_budgets_budget.lab: Still creating... [00m10s elapsed]
aws_budgets_budget.lab: Creation complete after 11s [id=111122223333:aws-lab-monthly-tf]

Apply complete! Resources: 1 added, 0 changed, 0 destroyed.

Outputs:

account_id = "111122223333"
budget_name = "aws-lab-monthly-tf"
```

Budget xuất hiện trên console, cạnh budget bạn tạo bằng tay ở Bài 2:

![Trang Budgets có hai budget: alarm-money và aws-lab-monthly-tf, cả hai Thresholds OK, Health status Healthy]({{ site.baseurl }}/assets/images/post_226/console-01-budget-from-terraform.jpg)

**State.** Sau apply, thư mục có thêm file `terraform.tfstate`. Đó là trí nhớ của Terraform:

```bash
terraform state list
terraform output
```
```
data.aws_caller_identity.me
aws_budgets_budget.lab
account_id = "111122223333"
budget_name = "aws-lab-monthly-tf"
```

Ba quy tắc với file state:

- **Không sửa tay.** Muốn thay đổi thì sửa code rồi plan, apply.
- **Không commit lên Git.** State chứa mọi thuộc tính của tài nguyên, đôi khi có cả mật khẩu (ví dụ mật khẩu database ở Bài 28).
- **Không làm mất.** Mất state thì Terraform quên mình đã tạo gì: lần apply sau nó sẽ cố tạo lại. Bài 48 sẽ chuyển state lên S3 cho an toàn và để cả team dùng chung.

Thêm file `.gitignore` ở thư mục `infra/`:

```gitignore
.terraform/
*.tfstate
*.tfstate.*
tfplan
```

File `.terraform.lock.hcl` thì **nên commit**: nó giữ cho mọi người trong team dùng cùng phiên bản provider.

**Sửa một tham số.** Giả sử muốn đổi ngưỡng lên 10 USD. Thử bằng cách truyền biến trên dòng lệnh:

```bash
terraform plan -var monthly_limit_usd=10
```
```
  # aws_budgets_budget.lab will be updated in-place
  ~ resource "aws_budgets_budget" "lab" {
        id                = "111122223333:aws-lab-monthly-tf"
      ~ limit_amount      = "5.0" -> "10"
        name              = "aws-lab-monthly-tf"
        # (11 unchanged attributes hidden)
        # (3 unchanged blocks hidden)
    }

Plan: 0 to add, 1 to change, 0 to destroy.
```

Dấu `~` là **sửa tại chỗ** (*update in-place*): budget giữ nguyên, chỉ đổi số tiền. Với một số tham số khác, AWS không cho sửa, và Terraform sẽ in ra `-/+` (*must be replaced*): xoá tài nguyên cũ rồi tạo tài nguyên mới
. Với database, `-/+` có thể nghĩa là mất dữ liệu, nên luôn đọc kỹ plan. Ta không apply thay đổi này.

**`terraform destroy`**: xoá mọi thứ trong state:

```bash
terraform destroy
```
```
  # aws_budgets_budget.lab will be destroyed
  - resource "aws_budgets_budget" "lab" {
  ...
Plan: 0 to add, 0 to change, 1 to destroy.

Do you really want to destroy all resources?
  Terraform will destroy all the resources managed by this configuration.
  Only 'yes' will be accepted to confirm.

  Enter a value: yes

aws_budgets_budget.lab: Destroying... [id=111122223333:aws-lab-monthly-tf]
aws_budgets_budget.lab: Destruction complete after 1s

Destroy complete! Resources: 1 destroyed.
```

Đây là điểm mạnh lớn nhất của Terraform với người học: **cuối mỗi lab, một lệnh `destroy` là dọn sạch**, không sót NAT Gateway hay load balancer nào.

#### 8. Cùng việc đó bằng AWS CLI

Để so sánh, tạo cùng budget bằng CLI. Với lệnh cần nhiều tham số lồng nhau, CLI nhận JSON từ file qua cú pháp `file://`.

`budget.json`:

```json
{
  "BudgetName": "aws-lab-monthly-cli",
  "BudgetType": "COST",
  "BudgetLimit": { "Amount": "5", "Unit": "USD" },
  "TimeUnit": "MONTHLY"
}
```

`notifications.json`:

```json
[
  {
    "Notification": {
      "NotificationType": "ACTUAL",
      "ComparisonOperator": "GREATER_THAN",
      "Threshold": 80,
      "ThresholdType": "PERCENTAGE"
    },
    "Subscribers": [{ "SubscriptionType": "EMAIL", "Address": "you@example.com" }]
  },
  {
    "Notification": {
      "NotificationType": "FORECASTED",
      "ComparisonOperator": "GREATER_THAN",
      "Threshold": 100,
      "ThresholdType": "PERCENTAGE"
    },
    "Subscribers": [{ "SubscriptionType": "EMAIL", "Address": "you@example.com" }]
  }
]
```

```bash
ACCOUNT_ID=$(aws sts get-caller-identity --query Account --output text)

aws budgets create-budget --account-id "$ACCOUNT_ID" \
  --budget file://budget.json \
  --notifications-with-subscribers file://notifications.json
```

Lệnh thành công không in ra gì. Kiểm tra:

```bash
aws budgets describe-budget --account-id "$ACCOUNT_ID" --budget-name aws-lab-monthly-cli \
  --query 'Budget.{Name:BudgetName,Limit:BudgetLimit,TimeUnit:TimeUnit,Start:TimePeriod.Start,Actual:CalculatedSpend.ActualSpend}'
aws budgets describe-notifications-for-budget --account-id "$ACCOUNT_ID" \
  --budget-name aws-lab-monthly-cli --output table
```
```
{
    "Name": "aws-lab-monthly-cli",
    "Limit": {
        "Amount": "5.0",
        "Unit": "USD"
    },
    "TimeUnit": "MONTHLY",
    "Start": "2026-12-01T07:00:00+07:00",
    "Actual": {
        "Amount": "0.011",
        "Unit": "USD"
    }
}
------------------------------------------------------------------------------------------------
|                                DescribeNotificationsForBudget                                |
+----------------------------------------------------------------------------------------------+
||                                        Notifications                                       ||
|+--------------------+---------------+--------------------+--------------------+-------------+|
|| ComparisonOperator | InAlarmCount  | NotificationState  | NotificationType   |  Threshold  ||
|+--------------------+---------------+--------------------+--------------------+-------------+|
||  GREATER_THAN      |  0            |  OK                |  ACTUAL            |  80.0       ||
||  GREATER_THAN      |  0            |  OK                |  FORECASTED        |  100.0      ||
|+--------------------+---------------+--------------------+--------------------+-------------+|
```

`--query 'Budget.{Name:BudgetName, ...}'` tạo một object mới chỉ gồm các trường được chọn, đặt lại tên cho gọn. Tháng này tài khoản lab đã tốn 0,011 USD.

Chạy lại lệnh `create-budget` lần hai:

```
aws: [ERROR]: An error occurred (DuplicateRecordException) when calling the CreateBudget operation: Error creating budget: aws-lab-monthly-cli - the budget already exists.
```

Đây là khác biệt cốt lõi giữa CLI và Terraform. CLI là **mệnh lệnh** (*imperative*): "tạo đi". Chạy hai lần là lỗi, hoặc tệ hơn là tạo hai cái. Terraform là **khai báo** (*declarative*): "phải có một cái". Chạy hai lần, lần thứ hai không làm gì.

Xoá:

```bash
aws budgets delete-budget --account-id "$ACCOUNT_ID" --budget-name aws-lab-monthly-cli
```

#### 9. Tìm mọi tài nguyên của lab bằng tag

Mọi tài nguyên của series mang tag `Project=aws-lab`. API **Resource Groups Tagging** tìm tài nguyên theo tag, nhưng chỉ trong **một Region** mỗi lần gọi. Vòng lặp sau hỏi mọi Region đang bật:

```bash
for r in $(aws ec2 describe-regions --query 'Regions[].RegionName' --output text); do
  aws resourcegroupstaggingapi get-resources --region "$r" \
    --tag-filters Key=Project,Values=aws-lab \
    --query 'ResourceTagMappingList[].ResourceARN' --output text
done
```
```
arn:aws:sso:::permissionSet/ssoins-1111111111111111/ps-2222222222222222
```

Sau khi dọn lab, chỉ còn permission set của tài khoản lab (miễn phí, giữ lại). Tài nguyên **global** như budget hay IAM được báo ở `us-east-1`. Lúc budget Terraform còn tồn tại, vòng lặp in thêm dòng `arn:aws:budgets::111122223333:budget/aws-lab-monthly-tf`.

Lưu vòng lặp này thành script `~/aws-todo/scripts/find-lab-resources.sh` và chạy sau mỗi buổi lab. Không in ra gì lạ là sạch.

#### Dọn tài nguyên

- Budget tạo bằng Terraform: đã xoá bằng `terraform destroy`.
- Budget tạo bằng CLI: đã xoá bằng `aws budgets delete-budget`.
- Giữ lại: budget tạo bằng tay ở Bài 2, profile `admin`, thư mục `~/aws-todo`.

#### Tóm tắt

- AWS CLI v2 đăng nhập qua IAM Identity Center bằng `aws configure sso` (một lần) và `aws sso login` (mỗi phiên). Không có access key dài hạn.
- Lệnh CLI có khuôn `aws <service> <thao-tác>`, tên thao tác là tên API. `--query` lọc output, `--output` đổi định dạng, `--region` và `--profile` ghi đè cấu hình.
- CLI, boto3 và Terraform cùng đi theo **credential provider chain**. Code không chứa credential; môi trường cung cấp nó.
- Terraform: viết trạng thái mong muốn, `plan` để xem sẽ làm gì, `apply` để làm, `destroy` để dọn. State là trí nhớ của Terraform: không sửa tay, không commit.
- CLI là mệnh lệnh (chạy hai lần thì lỗi), Terraform là khai báo (chạy hai lần không đổi gì).

#### Góc ôn thi SAA

| Đề nói | Hướng tới |
|---|---|
| "ứng dụng trên EC2 cần gọi S3, cách an toàn nhất để cấp credential" | **IAM role** gắn vào máy (instance profile). **Không** lưu access key trên máy hay trong code |
| "developer dùng CLI với credential tạm thời, đăng nhập một lần" | **IAM Identity Center** + `aws sso login` |
| "deploy cùng một hạ tầng cho nhiều môi trường, nhiều Region, lặp lại được" | **Infrastructure as Code**. Đề thi hỏi **CloudFormation** (công cụ IaC của AWS, Bài 48), cùng ý tưởng với Terraform |
| "chạy lệnh AWS CLI ngay trong trình duyệt, không cài gì" | **AWS CloudShell** |
| "access key bị lộ trên GitHub" | Vô hiệu hoá và xoá key ngay, xem CloudTrail để biết key đã làm gì, chuyển sang role / credential tạm thời |

#### Câu hỏi ôn tập

**Câu 1.** Một ứng dụng Python chạy trên EC2 cần đọc file từ S3. Developer đang để access key trong file `.env` trên máy. Cách nào tốt hơn?

- A. Mã hoá file `.env`.
- B. Gắn một IAM role có quyền đọc S3 vào máy EC2, bỏ access key; boto3 tự lấy credential tạm thời từ instance metadata.
- C. Đưa access key vào biến môi trường thay vì file.
- D. Ghi access key trực tiếp vào code rồi biên dịch.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Role cấp credential tạm thời, tự xoay vòng, và không có gì để lộ. boto3 tự tìm theo credential chain nên code không cần sửa. A, C, D vẫn dùng key dài hạn.
</details>

**Câu 2.** Developer chạy `export AWS_PROFILE=dev` rồi `aws s3 ls`, nhưng lệnh lại liệt kê bucket của tài khoản production. `aws configure list` cho thấy access_key có TYPE là `env`. Nguyên nhân là gì?

- A. Profile `dev` bị cấu hình sai Region.
- B. Biến môi trường `AWS_ACCESS_KEY_ID` và `AWS_SECRET_ACCESS_KEY` của production còn trong terminal, đứng trước profile trong credential chain.
- C. AWS CLI bị lỗi.
- D. Tài khoản dev và production dùng chung bucket.

<details markdown="1">
<summary>Đáp án</summary>

**B.** TYPE `env` nghĩa là credential đến từ biến môi trường. Trong chain, biến môi trường chứa key đứng trước profile chọn bằng `AWS_PROFILE`. (Nếu truyền `--profile` trên dòng lệnh thì profile đó được ưu tiên, vì tham số dòng lệnh đứng đầu chain.) Chạy `unset AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN` rồi thử lại.
</details>

**Câu 3.** Một team muốn tạo cùng một hạ tầng (VPC, load balancer, database) cho môi trường staging và production, giống hệt nhau, và review được mọi thay đổi trước khi áp dụng. Cách nào phù hợp nhất?

- A. Một người tạo bằng console, chụp ảnh từng bước cho người khác làm theo.
- B. Viết script bash gồm các lệnh AWS CLI tạo tài nguyên.
- C. Dùng Infrastructure as Code (CloudFormation hoặc Terraform), lưu trong Git, review qua pull request.
- D. Sao chép tài khoản staging sang production.

<details markdown="1">
<summary>Đáp án</summary>

**C.** IaC mô tả trạng thái mong muốn, lặp lại được, review được, và cho thấy trước sẽ thay đổi gì (`plan`, hoặc *change set* của CloudFormation). B lặp lại được nhưng chạy lần hai sẽ lỗi hoặc tạo trùng, và khó sửa. A dễ sai. D không có tính năng nào như vậy.
</details>

**Câu 4.** `terraform plan` in ra dòng: `Plan: 1 to add, 0 to change, 1 to destroy.` cho database production, kèm ký hiệu `-/+`. Nên làm gì?

- A. Apply ngay, vì Terraform luôn đúng.
- B. Dừng lại, tìm tham số nào gây ra việc thay thế (*forces replacement*), vì thay thế database có thể làm mất dữ liệu.
- C. Xoá file state rồi plan lại.
- D. Chạy `terraform destroy` trước rồi apply.

<details markdown="1">
<summary>Đáp án</summary>

**B.** `-/+` nghĩa là xoá rồi tạo lại. Với database, đó là mất dữ liệu nếu không có snapshot. Plan đánh dấu tham số gây ra việc này bằng chú thích `# forces replacement`. C làm Terraform quên tài nguyên đang có. D xoá luôn database.
</details>

**Câu 5.** Vì sao không nên commit file `terraform.tfstate` lên Git?

- A. Vì file quá lớn.
- B. Vì nó chứa toàn bộ thuộc tính của tài nguyên, có thể gồm cả mật khẩu và dữ liệu nhạy cảm; và nhiều người cùng sửa một file state trong Git dễ gây xung đột, mất đồng bộ.
- C. Vì Git không đọc được file JSON.
- D. Vì Terraform tự tạo lại state mỗi lần chạy.

<details markdown="1">
<summary>Đáp án</summary>

**B.** State có thể chứa bí mật, và cần cơ chế khoá khi nhiều người chạy cùng lúc. Giải pháp chuẩn là lưu state ở một backend từ xa như S3, có khoá và mã hoá (Bài 48). D sai: mất state là Terraform quên những gì nó đã tạo.
</details>

Bài tiếp theo dựng todo app trên máy bạn, thứ mà các bài sau sẽ đưa dần lên AWS.
