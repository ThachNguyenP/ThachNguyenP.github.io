---
layout: post
title:  "269. Making api with GraphQL (Fragment, Directive & thay đổi schema)."
date:   2026-12-04 14:06:00 +0700
author: thach
categories: [Coding]
tags: [Ruby, Rails]
image: assets/images/post_061/graphql.jpg
series: ruby-graphql-api
---
Bài cuối của series. Các bài trước tập trung vào phía server, bài này nhìn từ phía client: những cú pháp của câu query mà FE hay dùng, cách đưa schema cho FE, và cách thay đổi schema mà không làm hỏng app đang chạy.

#### Alias
Muốn gọi cùng một field 2 lần với argument khác nhau thì không được, vì 2 kết quả sẽ trùng key. **Alias** đặt tên khác cho kết quả:
```graphql
{
  nolan: user(id: 1) { name }
  messi: user(id: 2) { name }
}
```
```json
{
  "data": {
    "nolan": { "name": "Nolan" },
    "messi": { "name": "Messi" }
  }
}
```
Alias cũng dùng để đổi tên field cho khớp với code FE, ví dụ <mark>{ user(id: 1) { fullName: name } }</mark>.

#### Fragment
Khi nhiều chỗ cùng lấy một nhóm field giống nhau, gom chúng vào một **fragment** để không phải viết lại:
```graphql
fragment PostFields on Post {
  id
  title
  status
}

{
  nolan: user(id: 1) {
    name
    posts { ...PostFields }
  }
  messi: user(id: 2) {
    name
    posts { ...PostFields }
  }
}
```
<mark>on Post</mark> cho biết fragment này dùng cho type nào. Bài trước chúng ta đã gặp **inline fragment** <mark>... on User { name }</mark> với interface và union, đó là fragment không có tên, viết ngay tại chỗ.

Với React, mỗi component thường khai báo một fragment cho những field nó cần, component cha ghép các fragment lại thành câu query. Khi component cần thêm field, chỉ sửa fragment của nó.

#### Directive
Directive thay đổi câu query tùy theo variables. Có 2 directive chuẩn:
- <mark>@include(if: $bien)</mark>: chỉ lấy field khi <mark>$bien</mark> là <mark>true</mark>.
- <mark>@skip(if: $bien)</mark>: ngược lại, bỏ qua field khi <mark>$bien</mark> là <mark>true</mark>.

```graphql
query UserDetail($id: ID!, $withPosts: Boolean = false) {
  user(id: $id) {
    name
    posts @include(if: $withPosts) {
      title
    }
  }
}
```
<mark>$withPosts: Boolean = false</mark> là variable có **giá trị mặc định**, client không truyền thì là <mark>false</mark>.
```json
{ "id": 1 }
```
```json
{ "data": { "user": { "name": "Nolan" } } }
```
Truyền <mark>{ "id": 1, "withPosts": true }</mark> thì có thêm <mark>posts</mark>. Cùng một câu query dùng được cho cả màn hình danh sách và màn hình chi tiết. Vì field bị bỏ qua thì resolver cũng không chạy, nên không tốn thêm query nào xuống database.

#### Operation name
Ngay từ bài 2 chúng ta đã đặt tên cho câu query: <mark>query GetUser($id: ID!)</mark>. Tên không bắt buộc, nhưng nên đặt:
- Log server và các công cụ monitor sẽ hiện tên này, dễ biết câu nào chậm.
- Một document có thể chứa nhiều operation, khi đó phải gửi kèm <mark>operationName</mark> để server biết chạy câu nào.

```sh
curl -X POST http://localhost:3000/graphql \
  -H "Content-Type: application/json" \
  -d '{"query": "query A { hello } query B { me { name } }", "operationName": "A"}'
```
```json
{ "data": { "hello": "Hello World" } }
```
Không gửi <mark>operationName</mark> thì lỗi:
```json
{ "errors": [{ "message": "An operation name is required" }] }
```
<mark>GraphqlController</mark> do generator tạo ra đã đọc sẵn <mark>params[:operationName]</mark>, chúng ta không cần làm gì thêm.

#### Đưa schema cho FE
FE cần schema để có gợi ý khi viết query, để kiểm tra query có đúng không trước khi chạy, và để sinh type TypeScript (ví dụ bằng GraphQL Code Generator). Ở bài 8 chúng ta đã tắt introspection ở production, nên cách tốt nhất là dump schema ra file và commit cùng code.

Thêm rake task có sẵn của gem vào <mark>Rakefile</mark>:
```ruby
# Rakefile

require "graphql/rake_task"
GraphQL::RakeTask.new(schema_name: "GraphqlSampleSchema")
```
```sh
bin/rails graphql:schema:dump
# Schema IDL dumped into ./schema.graphql
# Schema JSON dumped into ./schema.json
```
- <mark>schema.graphql</mark>: dạng SDL, dễ đọc, dùng để review và cho các tool như GraphQL Code Generator.
- <mark>schema.json</mark>: kết quả của câu introspection, một số tool cũ cần định dạng này.

Lần đầu chạy, <mark>schema.json</mark> của tôi chỉ có một dòng lỗi:
```json
{
  "errors": [
    { "message": "Query has depth of 13, which exceeds max depth of 10" }
  ]
}
```
Câu introspection mà rake task (và cả Postman) dùng để đọc schema lồng tới 13 tầng, bị chính <mark>max_depth(10)</mark> ở bài 8 chặn. Sửa lại để không tính các field introspection vào độ sâu:
```ruby
# app/graphql/graphql_sample_schema.rb

max_depth(10, count_introspection_fields: false)
```

Đây là một đoạn của <mark>schema.graphql</mark>, đọc là hiểu API có những gì:
```graphql
type User implements Record {
  createdAt: ISO8601DateTime!
  displayName: String! @deprecated(reason: "Dùng field `name`")
  email: Email
  id: ID!
  name: String!
  posts: [Post!]!
}
```

#### Thay đổi schema
Với REST, muốn thay đổi lớn thì làm API mới <mark>/v2</mark>. GraphQL thường không đánh version, schema được thay đổi dần dần. Nguyên tắc là: **thêm thì được, bớt và sửa thì phải cẩn thận**, vì app mobile phiên bản cũ có thể vẫn đang gọi những field cũ trong nhiều tháng.

| Thay đổi | An toàn? |
|---|---|
| Thêm type, field, argument optional | An toàn |
| Thêm giá trị mới cho enum | Gần như an toàn, nhưng client cũ có thể không biết xử lý giá trị lạ |
| Xóa hoặc đổi tên field, argument | **Hỏng** client đang dùng |
| Đổi field trả về từ có thể null sang <mark>null: false</mark> | An toàn |
| Đổi field trả về từ <mark>null: false</mark> sang có thể null | **Hỏng**, client có thể không kiểm tra null |
| Thêm argument bắt buộc | **Hỏng** các câu query cũ |

Muốn bỏ một field thì làm từ từ: đánh dấu **deprecated** trước, đợi client chuyển hết sang field mới rồi mới xóa.
```ruby
# app/graphql/types/user_type.rb

field :display_name, String, null: false, deprecation_reason: "Dùng field `name`"
```
Field vẫn chạy bình thường, nhưng:
- Trong schema có thêm <mark>@deprecated(reason: "...")</mark>.
- Các editor hỗ trợ GraphQL (GraphiQL, extension GraphQL của VS Code...) sẽ gạch ngang field này khi FE viết query.
- Introspection mặc định không liệt kê field deprecated, muốn thấy phải truyền <mark>includeDeprecated: true</mark>.

Argument cũng deprecate được, chỉ với argument optional: <mark>argument :old_arg, String, required: false, deprecation_reason: "..."</mark>.

Để biết khi nào xóa được, có thể ghi log mỗi lần field deprecated được gọi, xem còn client nào dùng không.

#### Test để không lỡ tay thay đổi schema
Khi <mark>schema.graphql</mark> đã được commit, viết thêm một test so sánh nó với schema hiện tại:
```ruby
# spec/graphql/schema_snapshot_spec.rb

require "rails_helper"

RSpec.describe "schema.graphql" do
  it "khớp với schema hiện tại" do
    current = GraphqlSampleSchema.to_definition
    dumped = Rails.root.join("schema.graphql").read

    expect(current).to eq(dumped), "Schema đã thay đổi. Kiểm tra lại có làm hỏng client không, rồi chạy: bin/rails graphql:schema:idl"
  end
end
```
Thử thêm một field <mark>nickname</mark> vào <mark>UserType</mark> mà quên dump lại, test báo lỗi:
```text
Schema đã thay đổi. Kiểm tra lại có làm hỏng client không, rồi chạy: bin/rails graphql:schema:idl
...
+  nickname: String
```
Mỗi thay đổi schema giờ bắt buộc phải đi kèm thay đổi <mark>schema.graphql</mark>. Khi review pull request, chỉ cần nhìn diff của file này là biết API thay đổi gì, có xóa hay đổi tên field nào không.

#### Tổng kết series
Qua 11 bài, chúng ta đã đi qua gần như mọi thứ cần để làm API với GraphQL trên Rails:
1. Cài đặt và query <mark>hello</mark>.
2. <mark>Type</mark> và <mark>Query</mark> với argument, variables.
3. <mark>Mutation</mark> và xử lý lỗi.
4. Validate: format lỗi <mark>field</mark>/<mark>code</mark>/<mark>message</mark> cho FE, kiểm tra params trước khi tới model, custom validate.
5. Phân trang với <mark>connection_type</mark> và chống N+1 với <mark>Dataloader</mark>.
6. <mark>Subscription</mark> realtime qua ActionCable và Redis.
7. Authentication với token, phân quyền với <mark>ready?</mark> và <mark>authorized?</mark>.
8. Bảo vệ API: <mark>max_depth</mark>, <mark>max_complexity</mark>, timeout, tắt introspection, rate limit.
9. Viết test bằng RSpec.
10. Enum, Interface, Union, Input Object, Scalar và mutation xóa.
11. Fragment, alias, directive, dump schema và thay đổi schema an toàn.
