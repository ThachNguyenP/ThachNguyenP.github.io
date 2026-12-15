---
layout: post
title:  "379. AWS cho backend developer (Bài 50: Nhiều tài khoản và chi phí: Organizations, SCP, Control Tower, Cost Explorer, Compute Optimizer, Trusted Advisor)."
date:   2026-11-30 16:10:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, Organizations, SCP, Control Tower, Cost Explorer, Trusted Advisor]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 50
---
Cả series tới giờ chạy trong một tài khoản AWS duy nhất. Với một người học thì đủ, nhưng ở công ty, để production, staging và sandbox của nhiều đội chung một tài khoản là nguy hiểm: một lệnh `terraform destroy` nhầm có thể xoá cả production, quyền IAM ngày càng rối, và hoá đơn cuối tháng không biết khoản nào của ai. Cách AWS khuyên là **nhiều tài khoản**: mỗi môi trường, mỗi đội một tài khoản, gom lại dưới **AWS Organizations**, đặt giới hạn chung bằng **SCP**, và dựng sẵn khung bằng **Control Tower**.

Nửa sau của bài là chi phí: xem tiền đi đâu bằng **Cost Explorer**, đặt ngưỡng bằng **Budgets**, và tìm chỗ tiết kiệm bằng **Compute Optimizer** và **Trusted Advisor**.

> **Trong bài này**
> - **Bạn sẽ làm được:** hiểu cấu trúc Organizations (management account, OU, member account) và consolidated billing; viết SCP và kiểm tra nó bằng IAM Access Analyzer; hiểu SCP giới hạn quyền ra sao khi kết hợp với IAM policy; biết Control Tower dựng những gì; đọc chi phí theo dịch vụ, dự báo, cost allocation tag; biết Compute Optimizer và Trusted Advisor đưa ra khuyến nghị gì.
> - **Thời gian:** khoảng 45 phút.
> - **Chi phí:** gần như 0. Bài không tạo tài nguyên nào; mỗi lệnh gọi Cost Explorer API tốn 0,01 USD.
> - **Cần có:** quyền đọc Billing và Cost Management. Role lab của tôi (permission set `ClaudeLab` trong IAM Identity Center) bị chặn `organizations:*`, nên phần Organizations dùng công cụ kiểm tra policy thay vì console; mục 2.3 giải thích.
> - **Đề thi SAA-C03:** rất hay ra: SCP (không cấp quyền, chỉ giới hạn; không ảnh hưởng management account), consolidated billing và chia sẻ giảm giá, Control Tower và guardrail, Budgets so với Cost Explorer, cost allocation tag, Compute Optimizer cho right-sizing, Trusted Advisor và các gói Support.

> **Thuật ngữ trong bài**
> - **Management account**: tài khoản tạo Organization, trả tiền cho cả tổ chức; trước đây gọi là master account.
> - **Member account**: tài khoản thuộc Organization.
> - **OU (Organizational Unit)**: nhóm tài khoản trong Organization, có thể lồng nhau, ví dụ `Workloads/Prod`.
> - **SCP (Service Control Policy)**: policy gắn vào root, OU hoặc tài khoản, đặt **giới hạn tối đa** cho những gì principal trong tài khoản đó được làm.
> - **Guardrail / control**: quy tắc Control Tower áp lên tài khoản: chặn trước (preventive), phát hiện sau (detective) hoặc kiểm tra trước khi tạo tài nguyên (proactive).
> - **Right-sizing**: đổi tài nguyên sang cỡ vừa với tải thực tế.

#### 1. AWS Organizations

##### 1.1. Cấu trúc

```text
Root
├── Management account          (trả tiền, quản lý Organization; không chạy workload)
├── OU Security
│   ├── Log Archive             (CloudTrail, Config của mọi tài khoản đổ về đây)
│   └── Audit                   (đội bảo mật đọc được mọi tài khoản)
├── OU Workloads
│   ├── OU Prod  → todo-prod
│   └── OU Dev   → todo-dev, todo-staging
└── OU Sandbox   → sandbox-<tên người>
```

- **Tài khoản là ranh giới cô lập mạnh nhất** của AWS: tài nguyên, giới hạn dịch vụ (quota) và quyền IAM của tài khoản này không tự ảnh hưởng tài khoản khác. Đổi lại, muốn truy cập chéo phải cấu hình rõ ràng (role chéo tài khoản, resource policy, RAM).
- **OU** cho phép áp policy theo nhóm: SCP gắn vào OU `Prod` áp cho mọi tài khoản trong đó và mọi OU con.
- **Management account** nên chỉ dùng để quản trị và trả tiền. SCP không áp lên management account, nên workload chạy ở đó nằm ngoài mọi guardrail.
- Tài khoản mới tạo từ Organization (`CreateAccount`) không cần thẻ tín dụng, có sẵn role `OrganizationAccountAccessRole` để management account vào quản trị.

##### 1.2. Consolidated billing

Organization gộp hoá đơn của mọi tài khoản thành một:

| Lợi ích | Nghĩa là gì |
|---|---|
| Một hoá đơn | Management account trả cho cả tổ chức, vẫn xem được chi tiết từng tài khoản |
| Gộp mức sử dụng | Giá theo bậc (S3, data transfer...) tính trên tổng của mọi tài khoản, nên chạm bậc rẻ hơn sớm hơn |
| Chia sẻ Reserved Instances và Savings Plans | Cam kết mua ở tài khoản này được dùng cho phần sử dụng phù hợp ở tài khoản khác (có thể tắt chia sẻ cho từng tài khoản) |
| Free Tier | Chỉ một Free Tier cho cả tổ chức, không phải mỗi tài khoản một |

Organization có hai chế độ: **consolidated billing only** (chỉ gộp hoá đơn) và **all features** (thêm SCP, các policy khác, tích hợp dịch vụ như CloudTrail cho cả tổ chức, IAM Identity Center, GuardDuty delegated admin). Đề thi hay hỏi: muốn dùng SCP phải bật all features.

##### 1.3. Các loại policy của Organizations

| Loại | Áp lên | Dùng để |
|---|---|---|
| SCP (Service Control Policy) | IAM user và role trong member account | Giới hạn tối đa những API principal được gọi |
| RCP (Resource Control Policy) | Tài nguyên trong member account, ở một số dịch vụ như S3, KMS, SQS, STS, Secrets Manager | Giới hạn tối đa ai được truy cập tài nguyên, kể cả principal ngoài tổ chức |
| Tag policy | Tag của tài nguyên | Chuẩn hoá tên và giá trị tag (ví dụ `Project` phải viết đúng hoa thường) |
| Backup policy | AWS Backup | Áp kế hoạch backup chung cho mọi tài khoản |
| Declarative policy | Cấu hình dịch vụ (EC2, VPC, EBS) | Khoá một cấu hình, ví dụ chặn public access cho snapshot EBS |
| AI services opt-out | Dịch vụ AI | Không cho AWS dùng dữ liệu để cải thiện dịch vụ |

#### 2. Service Control Policy

##### 2.1. SCP giới hạn, không cấp quyền

Một request trong member account chỉ được phép khi **tất cả** các lớp sau cùng cho phép: SCP của mọi cấp từ root xuống tài khoản, RCP nếu có, permission boundary nếu có, và IAM policy của principal (hoặc resource policy). SCP chỉ là trần: SCP cho phép `s3:*` không tự cho ai quyền S3; người dùng vẫn cần IAM policy cho phép.

| Điều cần nhớ | Hệ quả |
|---|---|
| SCP không áp lên management account | Không đặt workload ở management account |
| SCP áp lên mọi principal của member account, kể cả root user của tài khoản đó | Admin của tài khoản con không gỡ được guardrail |
| SCP không áp lên service-linked role | Dịch vụ AWS vẫn làm được việc của mình |
| Mặc định mỗi cấp có `FullAWSAccess` | Bỏ policy này ở một OU mà không thay bằng allow khác là chặn hết mọi thứ |
| Deny ở bất kỳ cấp nào thắng mọi Allow | Guardrail thường viết dạng **deny list** (cho hết, chặn vài thứ); allow list (chỉ cho vài dịch vụ) chặt hơn nhưng khó bảo trì |

##### 2.2. Một bộ SCP mẫu

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "DenyOutsideAllowedRegions",
      "Effect": "Deny",
      "NotAction": [
        "iam:*", "organizations:*", "sts:*", "support:*", "budgets:*",
        "ce:*", "cloudfront:*", "route53:*", "route53domains:*", "waf:*", "wafv2:*", "health:*"
      ],
      "Resource": "*",
      "Condition": {
        "StringNotEquals": { "aws:RequestedRegion": ["ap-southeast-1", "us-east-1"] },
        "ArnNotLike": { "aws:PrincipalARN": "arn:aws:iam::*:role/OrgAdmin" }
      }
    },
    {
      "Sid": "ProtectAuditTrail",
      "Effect": "Deny",
      "Action": ["cloudtrail:DeleteTrail", "cloudtrail:StopLogging", "cloudtrail:UpdateTrail", "cloudtrail:PutEventSelectors"],
      "Resource": "*"
    },
    {
      "Sid": "NoLongTermAccessKeys",
      "Effect": "Deny",
      "Action": ["iam:CreateAccessKey", "iam:CreateUser"],
      "Resource": "*"
    },
    {
      "Sid": "DenyLeavingOrg",
      "Effect": "Deny",
      "Action": "organizations:LeaveOrganization",
      "Resource": "*"
    },
    {
      "Sid": "RequireEncryptedEbs",
      "Effect": "Deny",
      "Action": "ec2:CreateVolume",
      "Resource": "*",
      "Condition": { "Bool": { "ec2:Encrypted": "false" } }
    }
  ]
}
```

| Statement | Chặn gì, vì sao |
|---|---|
| `DenyOutsideAllowedRegions` | Mọi API ngoài Singapore và us-east-1. `NotAction` liệt kê các dịch vụ global (IAM, CloudFront, Route 53, Budgets...) vì API của chúng đi qua us-east-1 hoặc không có Region; role `OrgAdmin` được miễn để còn xử lý sự cố. Chặn Region thừa giúp không ai vô tình (hay kẻ chiếm tài khoản cố ý) chạy máy đào coin ở một Region không ai nhìn tới |
| `ProtectAuditTrail` | Tắt, xoá hay sửa trail CloudTrail. Kẻ tấn công thường xoá dấu vết trước tiên |
| `NoLongTermAccessKeys` | Tạo IAM user và access key; mọi người đăng nhập qua IAM Identity Center, pipeline dùng OIDC (Bài 49) |
| `DenyLeavingOrg` | Tài khoản tự rời Organization để thoát mọi SCP |
| `RequireEncryptedEbs` | Tạo volume EBS không mã hoá; dùng condition key của chính dịch vụ |

SCP có giới hạn 5.120 ký tự mỗi policy và tối đa 5 SCP gắn vào mỗi root, OU hay tài khoản, nên thường gom nhiều statement vào một policy như trên.

##### 2.3. Kiểm tra SCP mà không cần Organization

Role lab của tôi bị chặn `organizations:*`, nên không tạo hay gắn được SCP. Hai công cụ IAM vẫn cho thấy cách SCP hoạt động mà không cần quyền đó.

**IAM Access Analyzer `validate-policy`** kiểm tra cú pháp và logic của policy theo đúng loại, kể cả `SERVICE_CONTROL_POLICY`. File `scp-bad.json` có hai lỗi hay gặp: khai `Principal` (SCP không có principal, nó áp lên mọi principal của tài khoản) và gõ sai condition key:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": { "AWS": "*" },
      "Action": "s3:*",
      "Resource": "*"
    },
    {
      "Effect": "Deny",
      "Action": "ec2:RunInstances",
      "Resource": "*",
      "Condition": { "StringNotEquals": { "ec2:InstanceTyp": ["t4g.micro", "t4g.small"] } }
    }
  ]
}
```

```text
$ aws accessanalyzer validate-policy --policy-type SERVICE_CONTROL_POLICY --policy-document file://scp-guardrails.json

$ aws accessanalyzer validate-policy --policy-type SERVICE_CONTROL_POLICY --policy-document file://scp-bad.json
ERROR	SCP_SYNTAX_ERROR_PRINCIPAL	SCPs do not support specifying principals. Remove the Principal or NotPrincipal element.
ERROR	INVALID_SERVICE_CONDITION_KEY	The condition key ec2:InstanceTyp does not exist in the service ec2. Use a valid condition key.

```

Bộ guardrail ở 2.2 không có lỗi nào. Lỗi gõ sai condition key là loại nguy hiểm: IAM không từ chối policy có key lạ, nó chỉ coi điều kiện là không khớp. Với `StringNotEquals`, key không tồn tại khiến điều kiện **luôn đúng**, nên statement deny kia sẽ chặn **mọi** lệnh `RunInstances`, kể cả loại được phép. Luôn chạy `validate-policy` trước khi gắn SCP.

**IAM policy simulator** cho thấy hiệu ứng của một deny tường minh. Permission set `ClaudeLab` mà tôi dùng cho lab có policy `AdministratorAccess`, cộng một inline policy deny vài hành động, giống cách một SCP đặt trần lên quyền admin:

```text
$ aws iam simulate-principal-policy --policy-source-arn arn:aws:iam::111122223333:role/aws-reserved/sso.amazonaws.com/ap-southeast-1/AWSReservedSSO_ClaudeLab_<id> \
    --action-names cloudtrail:DeleteTrail cloudtrail:LookupEvents iam:CreateAccessKey organizations:ListAccounts s3:ListAllMyBuckets ec2:RunInstances
------------------------------------------------
|            SimulatePrincipalPolicy           |
+-----------------------------+----------------+
|  cloudtrail:DeleteTrail     |  explicitDeny  |
|  cloudtrail:LookupEvents    |  allowed       |
|  iam:CreateAccessKey        |  explicitDeny  |
|  organizations:ListAccounts |  explicitDeny  |
|  s3:ListAllMyBuckets        |  allowed       |
|  ec2:RunInstances           |  allowed       |
+-----------------------------+----------------+
```

`AdministratorAccess` cho phép mọi thứ, nhưng `explicitDeny` thắng: role này không xoá được trail (Bài 37 gặp đúng lỗi này khi dọn tài nguyên), không tạo được access key, không đọc được Organization. Khác biệt với SCP: inline policy chỉ áp cho role này; SCP áp cho mọi principal của mọi tài khoản trong OU, và admin của tài khoản con không sửa được.

#### 3. Control Tower

Dựng một tổ chức nhiều tài khoản đúng chuẩn bằng tay mất nhiều việc: OU, tài khoản log và audit, CloudTrail và Config cho mọi tài khoản, SCP, IAM Identity Center. **AWS Control Tower** làm tất cả trong một lần dựng gọi là **landing zone**:

| Thành phần | Nghĩa là gì |
|---|---|
| Landing zone | Cấu trúc nền: OU `Security` với tài khoản **Log Archive** và **Audit**, CloudTrail cho cả tổ chức, AWS Config, IAM Identity Center |
| Control (guardrail) **preventive** | Chặn trước bằng SCP, ví dụ không cho tắt CloudTrail, chặn Region không dùng |
| Control **detective** | Phát hiện sau bằng AWS Config rule, ví dụ báo khi bucket S3 bị public, root user không có MFA |
| Control **proactive** | Kiểm tra template CloudFormation bằng hook trước khi tạo tài nguyên |
| Account Factory | Tạo tài khoản mới đã áp sẵn mọi guardrail của OU, kể cả qua Service Catalog hoặc Terraform (AFT) |
| Dashboard | Xem tài khoản nào vi phạm control nào |

Control Tower chạy trên Organizations, cần quyền ở management account, và tính tiền cho các dịch vụ bên dưới (Config, CloudTrail, S3), nên lab không dựng. Gọi `controltower list-landing-zones` từ tài khoản lab trả về danh sách rỗng. Với đề thi: "nhiều tài khoản, tuân thủ quy chuẩn, tự động, ít công sức" là Control Tower; "quy tắc chặn cho cả OU" là SCP; "phát hiện cấu hình sai" là Config rule (detective control).

#### 4. Chi phí đi đâu: Cost Explorer, cost allocation tag và Budgets

##### 4.1. Cost Explorer

**Cost Explorer** hiển thị chi phí và mức sử dụng theo thời gian, lọc và nhóm theo dịch vụ, tài khoản, Region, loại mua, tag. Dữ liệu có độ trễ tới 24 giờ, mặc định xem lại được 13 tháng (có thể bật lưu dài hơn), dự báo được tới 12 tháng tới. Trên console thì miễn phí; qua API thì 0,01 USD mỗi request.

Trên console, trang Cost Explorer báo "Access denied" với role lab của tôi, trong khi cùng role đó gọi API thành công. Tôi chưa xác định được console cần thêm quyền gì, nên số liệu dưới đây lấy qua CLI:

```text
$ aws ce get-cost-and-usage --time-period Start=2026-12-01,End=2026-12-15 --granularity MONTHLY \
    --metrics UnblendedCost --group-by Type=DIMENSION,Key=SERVICE
    1.19  Amazon Relational Database Service
    0.50  Amazon Route 53
    0.48  Amazon Elastic Load Balancing
    0.39  Amazon Virtual Private Cloud
    0.34  Amazon Elastic Compute Cloud - Compute
    0.31  Tax
    0.22  EC2 - Other
    0.06  DynamoDB Accelerator (DAX)
    0.04  Amazon ElastiCache
    0.01  Amazon Simple Storage Service
    0.01  AWS Cost Explorer
    0.01  Amazon DynamoDB
    0.01  (13 dịch vụ khác, mỗi dịch vụ dưới 0,01 USD)
    3.57  TỔNG
```

Đây là chi phí thật của các lab trong nửa đầu tháng 12, chưa gồm ECS, ALB, CloudFront của Bài 49 vì độ trễ dữ liệu. Vài điều đọc được:

- RDS đứng đầu (1,19 USD) dù chỉ chạy vài giờ trong các bài RDS và Aurora: database là tài nguyên đắt nhất của lab, đúng như các bài đó cảnh báo.
- Route 53 0,50 USD là phí hosted zone cố định hằng tháng; ELB và VPC (chủ yếu IPv4 public và VPC endpoint interface) theo sau. Các dịch vụ serverless (Lambda, API Gateway, SQS, DynamoDB) gần như bằng 0 với lượng traffic của lab.
- Dòng "AWS Cost Explorer 0,01 USD" chính là các lệnh API vừa gọi.

##### 4.2. Cost allocation tag

Mọi tài nguyên của lab đều có tag `Project=aws-lab`. Nhưng muốn nhóm chi phí theo tag, tag đó phải được **bật làm cost allocation tag** trong Billing (ở management account nếu có Organization):

```text
$ aws ce list-cost-allocation-tags --query "CostAllocationTags[].[TagKey,Type,Status]" --output text
ManagedBy	UserDefined	Inactive
Name	UserDefined	Inactive
Project	UserDefined	Inactive
aws:cloudformation:stack-name	AWSGenerated	Inactive
aws:createdBy	AWSGenerated	Inactive
... (27 tag)
```

Tag `Project` đang `Inactive`, nên Cost Explorer chưa nhóm theo nó được. Sau khi bật, tag chỉ áp cho chi phí phát sinh **từ lúc bật** (có thể yêu cầu backfill tối đa 12 tháng), và cần tới 24 giờ để xuất hiện. Bài học: bật cost allocation tag ngay từ đầu dự án, kết hợp tag policy (mục 1.3) để mọi người gắn tag giống nhau. Tag `aws:` (AWS-generated) như `aws:createdBy` cũng phải bật mới dùng được.

##### 4.3. Budgets

Budget `alarm-money` tạo ở Bài 2, ngưỡng 1 USD mỗi tháng:

```text
$ aws budgets describe-budgets --account-id 111122223333 \
    --query "Budgets[].[BudgetName,BudgetLimit.Amount,TimeUnit,CalculatedSpend.ActualSpend.Amount,CalculatedSpend.ForecastedSpend.Amount]"
alarm-money	1.0	MONTHLY	3.574	4.436

$ aws budgets describe-notifications-for-budget --account-id 111122223333 --budget-name alarm-money
ACTUAL	GREATER_THAN	1.0	ABSOLUTE_VALUE	ALARM
```

Chi phí thật tháng này (3,57 USD) đã vượt ngưỡng, nên cảnh báo `ACTUAL > 1 USD` đang ở trạng thái `ALARM`. Budget làm đúng việc của nó: **báo**, không chặn. Dự báo cả tháng 4,44 USD. Muốn tự động phản ứng thì dùng **budget actions** (gắn một IAM policy hay SCP deny, hoặc stop EC2, RDS khi vượt ngưỡng), hoặc gửi cảnh báo qua SNS rồi để Lambda xử lý.

| Công cụ | Trả lời câu hỏi |
|---|---|
| Cost Explorer | Tiền đã đi đâu, xu hướng ra sao, tháng sau dự kiến bao nhiêu |
| Budgets | Báo khi chi phí (thật hoặc dự báo), mức sử dụng, độ phủ RI/Savings Plans vượt ngưỡng |
| Cost Anomaly Detection | Báo khi chi phí tăng bất thường so với lịch sử, dùng machine learning, không cần đặt ngưỡng |
| Data Exports (Cost and Usage Report, CUR) | Dữ liệu chi phí chi tiết nhất, theo giờ và theo tài nguyên, xuất ra S3 để truy vấn bằng Athena hoặc QuickSight |
| Pricing Calculator | Ước tính chi phí trước khi xây |

#### 5. Tìm chỗ tiết kiệm: Compute Optimizer và Trusted Advisor

##### 5.1. Compute Optimizer

**AWS Compute Optimizer** đọc metric CloudWatch (mặc định 14 ngày gần nhất, tuỳ chọn trả phí lên tới 93 ngày) của EC2, Auto Scaling group, EBS, Lambda, ECS trên Fargate, RDS, rồi đề xuất cỡ phù hợp: instance đang over-provisioned (CPU trung bình 5% trên `m5.xlarge` thì nên xuống `m5.large` hoặc `t4g`), under-provisioned, hay đã vừa. Dịch vụ miễn phí ở mức cơ bản nhưng phải **opt-in** từng tài khoản (hoặc cả Organization từ management account):

```text
$ aws compute-optimizer get-enrollment-status
{
    "status": "Inactive",
    "memberAccountsEnrolled": false
}

```

Tài khoản lab chưa opt-in, và tài nguyên của lab cũng không chạy đủ lâu (cần ít nhất khoảng 30 giờ metric) để có khuyến nghị, nên tôi không bật. **Cost Optimization Hub** gom khuyến nghị của Compute Optimizer cùng các cơ hội mua Savings Plans, Reserved Instances, xoá tài nguyên không dùng, thành một danh sách có ước tính tiền tiết kiệm.

##### 5.2. Trusted Advisor

**Trusted Advisor** kiểm tra tài khoản theo năm nhóm: cost optimization, performance, security, fault tolerance, service limits (và operational excellence). Số check phụ thuộc gói **AWS Support**:

| Gói Support | Trusted Advisor |
|---|---|
| Basic (miễn phí), Developer | Các check bảo mật cốt lõi (S3 bucket permissions, security group mở cổng nhạy cảm, IAM use, MFA cho root, snapshot EBS và RDS public) và service limits |
| Business, Enterprise On-Ramp, Enterprise | Toàn bộ check, kể cả cost optimization (EC2 rảnh, EBS không gắn, Elastic IP không dùng...), API và tự động refresh, tích hợp EventBridge |

![Trang Security của Trusted Advisor trên tài khoản gói Basic: check Amazon EBS Public Snapshots và Amazon RDS Public Snapshots đều xanh, 0 snapshot public; check Amazon S3 Bucket Permissions bên dưới](/assets/images/post_379/console-01-trusted-advisor.jpg)

```text
$ aws trustedadvisor list-recommendations --region us-east-1

```

Với gói Basic, API của Trusted Advisor bị từ chối "due to support level"; trang console vẫn xem được các check cốt lõi. Các gói Support còn khác nhau ở thời gian phản hồi khi production gặp sự cố (Business: dưới 1 giờ; Enterprise: dưới 15 phút cho sự cố nghiêm trọng nhất) và có hay không Technical Account Manager (TAM), một câu đề thi hay hỏi.

#### 6. Kiểm tra

**Mức 1, tự kiểm tra bằng script.** Script chỉ đọc, không tạo gì:

```text
$ bash lab/org-50/check-50.sh
PASS  scp-guardrails.json: 0 lỗi
PASS  scp-bad.json: 2 lỗi (Principal, condition key sai)
PASS  ClaudeLab: cloudtrail:DeleteTrail = explicitDeny
PASS  budget alarm-money: cảnh báo ACTUAL > 1.0 USD
PASS  cost allocation tag Project: Inactive
5 PASS, 0 FAIL
```

**Mức 2, tự làm lại.** Viết một SCP chỉ cho phép tạo EC2 loại `t4g.micro` và `t4g.small` (dùng đúng condition key `ec2:InstanceType`), kiểm tra bằng `validate-policy`. Nếu có quyền ở management account của chính bạn, tạo một OU `Sandbox`, gắn SCP chặn Region, rồi thử tạo tài nguyên ở Region bị chặn từ một tài khoản trong OU đó.

**Mức 3, trả lời không cần console.** Admin của một member account có `AdministratorAccess` nhưng không xoá được trail CloudTrail; vì sao? Vì sao không nên chạy workload ở management account? Budget và Cost Anomaly Detection khác nhau ở đâu?

#### 7. Dọn tài nguyên

Bài không tạo tài nguyên nào: Access Analyzer `validate-policy` và policy simulator chỉ đọc, các lệnh Cost Explorer API tốn tổng cộng vài cent. Budget `alarm-money` của Bài 2 vẫn giữ, Compute Optimizer và cost allocation tag không bật.

#### Tóm tắt

- Nhiều tài khoản là cách cô lập mạnh nhất giữa môi trường và đội. AWS Organizations gom tài khoản thành cây OU, gộp hoá đơn (consolidated billing: một hoá đơn, gộp bậc giá, chia sẻ RI và Savings Plans).
- SCP đặt trần quyền cho mọi principal trong member account, kể cả root user; không cấp quyền; không áp lên management account và service-linked role. Cần chế độ all features.
- Viết SCP dạng deny list cho các guardrail chung: chặn Region, bảo vệ CloudTrail, cấm access key dài hạn, cấm rời Organization. Luôn kiểm tra bằng Access Analyzer `validate-policy`: condition key gõ sai có thể biến một deny thành chặn tất cả.
- Control Tower dựng landing zone (tài khoản Log Archive, Audit, CloudTrail, Config, Identity Center) và áp control preventive (SCP), detective (Config rule), proactive (CloudFormation hook); Account Factory tạo tài khoản mới đã có guardrail.
- Cost Explorer xem và dự báo chi phí; cost allocation tag phải được bật mới nhóm chi phí theo tag được; Budgets báo khi vượt ngưỡng (budget actions để tự phản ứng); Cost Anomaly Detection báo chi phí bất thường; CUR cho dữ liệu chi tiết nhất.
- Compute Optimizer đề xuất right-sizing từ metric CloudWatch (phải opt-in). Trusted Advisor kiểm tra theo năm nhóm; đầy đủ check chỉ có từ gói Business Support.

#### Góc ôn thi SAA

| Đề nói | Nghĩ ngay tới |
|---|---|
| Ngăn mọi tài khoản trong OU dùng một dịch vụ hay Region, kể cả admin của tài khoản đó | SCP gắn vào OU |
| Đã cho IAM policy nhưng user trong member account vẫn bị từ chối | SCP ở một cấp nào đó không cho phép (hoặc deny) |
| Giới hạn quyền của chính management account | Không làm được bằng SCP; dùng IAM, và không chạy workload ở đó |
| Giảm giá theo bậc, chia sẻ Reserved Instances giữa nhiều tài khoản | Organizations consolidated billing |
| Dựng môi trường nhiều tài khoản theo chuẩn, tự động áp guardrail | Control Tower (landing zone, Account Factory) |
| Phát hiện tài nguyên vi phạm quy chuẩn trong mọi tài khoản | Control detective (AWS Config rule) |
| Tách chi phí theo dự án, đội | Cost allocation tag (bật trong Billing), tag policy |
| Báo khi chi phí tháng dự báo vượt ngưỡng | AWS Budgets (forecasted) |
| Chi phí tăng đột biến, không biết đặt ngưỡng nào | Cost Anomaly Detection |
| Dữ liệu chi phí chi tiết nhất để phân tích bằng SQL | Cost and Usage Report (Data Exports) + Athena |
| EC2 quá lớn so với tải, muốn đề xuất cỡ phù hợp | Compute Optimizer |
| Kiểm tra security group mở, quota sắp chạm, tài nguyên rảnh | Trusted Advisor (đủ check với Business Support trở lên) |
| Phản hồi dưới 15 phút khi production sập, có TAM | Enterprise Support |

#### Câu hỏi ôn tập

**1.** Công ty có 30 tài khoản trong một Organization. Đội bảo mật muốn chắc rằng không ai, kể cả admin của từng tài khoản, tắt được CloudTrail hay tạo tài nguyên ngoài hai Region được duyệt. Làm thế nào?

<details markdown="1"><summary>Đáp án</summary>
Bật chế độ all features cho Organization, viết SCP deny `cloudtrail:StopLogging`, `DeleteTrail`, `UpdateTrail` và deny mọi action (trừ dịch vụ global) khi `aws:RequestedRegion` không thuộc hai Region được duyệt, rồi gắn SCP vào root hoặc các OU chứa workload. SCP áp lên mọi principal của member account, kể cả root user, nên admin tài khoản con không gỡ được. Tốt hơn nữa là dùng CloudTrail organization trail từ management account, hoặc dựng bằng Control Tower, nơi các control này có sẵn.
</details>

**2.** Một developer trong member account có IAM policy cho phép `dynamodb:*` nhưng vẫn bị `AccessDenied` khi tạo bảng. Admin kiểm tra IAM thấy không có deny nào. Nguyên nhân có thể là gì?

<details markdown="1"><summary>Đáp án</summary>
Một SCP ở root, ở OU nào đó trên đường từ root xuống tài khoản, hoặc ở chính tài khoản đó không cho phép DynamoDB: có thể là một deny tường minh (ví dụ chặn Region đang dùng), hoặc OU đó đã bỏ `FullAWSAccess` và dùng allow list không có `dynamodb:*`. Quyền hiệu lực là giao của SCP mọi cấp và IAM policy. Cũng có thể là permission boundary của user hoặc RCP. Thông báo lỗi của nhiều dịch vụ nói rõ "with an explicit deny in a service control policy".
</details>

**3.** Một công ty mua Reserved Instances ở tài khoản `prod`, nhưng tài khoản `analytics` cũng chạy cùng loại instance. Cả hai thuộc cùng Organization. Phần giảm giá có áp cho `analytics` không?

<details markdown="1"><summary>Đáp án</summary>
Có, mặc định với consolidated billing: phần RI (và Savings Plans) chưa dùng hết ở `prod` được áp cho mức sử dụng phù hợp (cùng loại, cùng Availability Zone hoặc Region tuỳ phạm vi RI) ở tài khoản khác trong cùng Organization. Management account có thể tắt chia sẻ cho từng tài khoản nếu muốn mỗi tài khoản tự chịu chi phí của mình.
</details>

**4.** Ban giám đốc muốn biết mỗi dự án tiêu bao nhiêu tiền AWS mỗi tháng. Mọi tài nguyên đã có tag `Project`, nhưng Cost Explorer không cho nhóm theo tag đó. Vì sao, và cần làm gì?

<details markdown="1"><summary>Đáp án</summary>
Tag phải được bật làm cost allocation tag trong Billing and Cost Management (ở management account nếu dùng Organization); tag chưa bật thì không xuất hiện trong Cost Explorer, Budgets hay CUR. Sau khi bật, dữ liệu xuất hiện trong khoảng 24 giờ và chỉ áp cho chi phí từ lúc bật (có thể yêu cầu backfill). Nên thêm tag policy của Organizations để chuẩn hoá giá trị tag, và dùng AWS Config rule `required-tags` để phát hiện tài nguyên thiếu tag.
</details>

**5.** Một đội chạy 40 instance EC2 `m5.2xlarge`, CPU trung bình 8%. Họ muốn đề xuất cỡ instance phù hợp dựa trên dữ liệu sử dụng thực tế, chi phí thấp nhất. Dùng gì?

<details markdown="1"><summary>Đáp án</summary>
AWS Compute Optimizer: opt-in cho tài khoản (hoặc cả Organization), dịch vụ phân tích metric CloudWatch (mặc định 14 ngày) và đề xuất loại, cỡ instance nhỏ hơn hoặc dòng khác (ví dụ Graviton) kèm ước tính tiết kiệm và rủi ro hiệu năng. Muốn tính cả bộ nhớ thì cài CloudWatch agent để có metric memory. Cost Optimization Hub gom các khuyến nghị này cùng cơ hội mua Savings Plans.
</details>

Bài 51 chuyển sang độ tin cậy: RTO và RPO, bốn chiến lược khôi phục thảm hoạ, AWS Backup, và các dịch vụ đưa dữ liệu, máy chủ từ on-premises lên AWS.
