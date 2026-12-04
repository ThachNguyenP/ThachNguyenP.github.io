---
layout: post
title:  "267. Making api with GraphQL (Testing)."
date:   2026-12-04 14:04:00 +0700
author: thach
categories: [Coding]
tags: [Ruby, Rails, Testing]
image: assets/images/post_267/graphql-testing.png
series: ruby-graphql-api
---
Tới giờ chúng ta toàn test bằng curl. Được, nhưng mỗi lần sửa code lại phải gọi tay từng câu. Bài này viết test tự động bằng RSpec cho những gì đã làm: query, mutation, phân quyền, N+1, giới hạn của schema.

#### Cài đặt
```sh
bundle add rspec-rails --group "development,test"
rails g rspec:install
```
Mở comment dòng này trong <mark>spec/rails_helper.rb</mark> để RSpec tự load các file trong <mark>spec/support</mark>:
```ruby
# spec/rails_helper.rb

Rails.root.glob('spec/support/**/*.rb').sort_by(&:to_s).each { |f| require f }
```

#### Test ở đâu
Có 2 cách:
- **Gọi thẳng schema**: <mark>GraphqlSampleSchema.execute(query, variables:, context:)</mark>. Nhanh, không qua HTTP, tự truyền <mark>current_user</mark> vào context. Dùng cho hầu hết test.
- **Request spec**: gọi <mark>POST /graphql</mark> thật. Chậm hơn, chỉ cần vài test cho những gì nằm ở controller, như đọc token từ header.

Viết một helper cho cách thứ nhất:
```ruby
# spec/support/graphql_helpers.rb

module GraphqlHelpers
  # chạy query trực tiếp trên schema, không qua HTTP
  def execute_graphql(query, variables: {}, current_user: nil)
    GraphqlSampleSchema.execute(
      query,
      variables:,
      context: { current_user: }
    ).to_h
  end
end

RSpec.configure do |config|
  config.include GraphqlHelpers, type: :graphql
  config.include GraphQL::Testing::Helpers.for(GraphqlSampleSchema), type: :graphql
  config.define_derived_metadata(file_path: %r{/spec/graphql/}) do |metadata|
    metadata[:type] = :graphql
  end
end
```
- <mark>define_derived_metadata</mark>: mọi file trong <mark>spec/graphql/</mark> tự có <mark>type: :graphql</mark>, nên tự có helper.
- <mark>GraphQL::Testing::Helpers</mark>: có sẵn trong gem, dùng để test riêng một field (xem phần Type bên dưới).

Kết quả <mark>.to_h</mark> là một hash với key dạng string, giống JSON trả về cho client, nên dùng <mark>dig</mark> để lấy giá trị.

#### Test query
```ruby
# spec/graphql/queries/users_spec.rb

require "rails_helper"

RSpec.describe "Query users" do
  let!(:nolan) { User.create!(name: "Nolan", email: "nolan@example.com", password: "password") }
  let!(:messi) { User.create!(name: "Messi", email: "messi@example.com", password: "password") }

  let(:query) do
    <<~GQL
      query($first: Int, $after: String) {
        users(first: $first, after: $after) {
          nodes { name }
          pageInfo { hasNextPage endCursor }
        }
      }
    GQL
  end

  it "trả về user theo trang" do
    result = execute_graphql(query, variables: { first: 1 })
    users = result.dig("data", "users")

    expect(users["nodes"]).to eq([{ "name" => "Nolan" }])
    expect(users["pageInfo"]["hasNextPage"]).to be true

    next_page = execute_graphql(query, variables: { first: 1, after: users["pageInfo"]["endCursor"] })
    expect(next_page.dig("data", "users", "nodes")).to eq([{ "name" => "Messi" }])
  end
end
```
Nên dùng **variables** trong test giống như FE, thay vì nối chuỗi vào câu query.

#### Test N+1
Bài 4 chúng ta đã chống N+1 bằng Dataloader. Nhưng chỉ cần ai đó sửa <mark>dataload_association(:posts)</mark> thành <mark>object.posts</mark> là N+1 quay lại mà không ai biết. Viết test đếm số câu SQL:
```ruby
# spec/graphql/queries/users_spec.rb

it "không bị N+1 khi lấy posts" do
  [nolan, messi].each { |u| 2.times { |i| u.posts.create!(title: "Post #{i}") } }

  queries = []
  callback = ->(*, payload) { queries << payload[:sql] if payload[:sql].start_with?("SELECT") }
  ActiveSupport::Notifications.subscribed(callback, "sql.active_record") do
    execute_graphql("{ users { nodes { posts { title } } } }")
  end

  expect(queries.size).to eq(2)
end
```
Tôi thử sửa lại thành <mark>object.posts</mark>, test báo lỗi ngay:
```text
expected: 2
     got: 3
```
2 user là 3 câu, 100 user sẽ là 101 câu.

#### Test mutation
Mutation tạo post (bài 5, 6): test trường hợp thành công, chưa đăng nhập, lỗi validate (model <mark>Post</mark> có <mark>validates :title, presence: true</mark>), và có trigger subscription hay không.
```ruby
# spec/graphql/mutations/create_post_spec.rb

require "rails_helper"

RSpec.describe Mutations::CreatePost do
  let(:user) { User.create!(name: "Nolan", email: "nolan@example.com", password: "password") }

  let(:mutation) do
    <<~GQL
      mutation($title: String!) {
        createPost(input: { title: $title }) {
          post { title author { name } }
          errors
        }
      }
    GQL
  end

  it "tạo post cho user đang đăng nhập" do
    result = execute_graphql(mutation, variables: { title: "Hello" }, current_user: user)

    expect(result.dig("data", "createPost", "post")).to eq(
      "title" => "Hello", "author" => { "name" => "Nolan" }
    )
    expect(user.posts.count).to eq(1)
  end

  it "báo lỗi khi chưa đăng nhập" do
    result = execute_graphql(mutation, variables: { title: "Hello" })

    expect(result.dig("data", "createPost")).to be_nil
    expect(result["errors"].first["extensions"]).to eq("code" => "UNAUTHENTICATED")
    expect(Post.count).to eq(0)
  end

  it "trả lỗi validate trong field errors" do
    result = execute_graphql(mutation, variables: { title: "" }, current_user: user)

    expect(result.dig("data", "createPost", "errors")).to eq(["Title can't be blank"])
  end

  it "trigger subscription postCreated" do
    expect(GraphqlSampleSchema.subscriptions).to receive(:trigger)
      .with(:post_created, { user_id: user.id }, an_instance_of(Post))

    execute_graphql(mutation, variables: { title: "Hello" }, current_user: user)
  end
end
```
Test subscription đầy đủ qua websocket thì khá phức tạp. Ở đây tôi chỉ kiểm tra mutation có gọi <mark>trigger</mark> với đúng argument hay không, phần gửi dữ liệu là việc của gem và ActionCable.

Mutation sửa post (bài 6): chủ post sửa được, người khác thì không.
```ruby
# spec/graphql/mutations/update_post_spec.rb

require "rails_helper"

RSpec.describe Mutations::UpdatePost do
  let(:nolan) { User.create!(name: "Nolan", email: "nolan@example.com", password: "password") }
  let(:messi) { User.create!(name: "Messi", email: "messi@example.com", password: "password") }
  let(:post) { messi.posts.create!(title: "Ballon d'Or") }

  let(:mutation) do
    <<~GQL
      mutation($id: ID!, $title: String) {
        updatePost(input: { id: $id, title: $title }) {
          post { title }
          errors
        }
      }
    GQL
  end

  it "chủ post sửa được" do
    result = execute_graphql(mutation, variables: { id: post.id, title: "Number 8" }, current_user: messi)

    expect(result.dig("data", "updatePost", "post", "title")).to eq("Number 8")
  end

  it "người khác không sửa được" do
    result = execute_graphql(mutation, variables: { id: post.id, title: "Hacked" }, current_user: nolan)

    expect(result["errors"].first["extensions"]).to eq("code" => "FORBIDDEN")
    expect(post.reload.title).to eq("Ballon d'Or")
  end

  it "báo lỗi khi không tìm thấy post" do
    result = execute_graphql(mutation, variables: { id: 0, title: "x" }, current_user: nolan)

    expect(result["errors"].first["message"]).to eq("Record not found")
  end
end
```
Lưu ý: với test phân quyền, ngoài kiểm tra lỗi trả về, nhớ kiểm tra **dữ liệu không bị đổi** (<mark>post.reload.title</mark>). Có những bug trả về lỗi nhưng vẫn lưu xuống database.

#### Test một field
Muốn test field <mark>email</mark> chỉ hiện cho chính chủ, viết cả câu query thì hơi dài. <mark>run_graphql_field</mark> chạy đúng một field trên một object:
```ruby
# spec/graphql/types/user_type_spec.rb

require "rails_helper"

RSpec.describe Types::UserType do
  let(:nolan) { User.create!(name: "Nolan", email: "nolan@example.com", password: "password") }
  let(:messi) { User.create!(name: "Messi", email: "messi@example.com", password: "password") }

  it "chính chủ xem được email" do
    email = run_graphql_field("User.email", nolan, context: { current_user: nolan })
    expect(email).to eq("nolan@example.com")
  end

  it "người khác không xem được email" do
    email = run_graphql_field("User.email", nolan, context: { current_user: messi })
    expect(email).to be_nil
  end
end
```
<mark>"User.email"</mark> là tên type và tên field phía GraphQL (camelCase), không phải tên class Ruby.

#### Test giới hạn của schema
Bài 7 đã đặt <mark>max_depth</mark> và <mark>max_complexity</mark>. Test để không ai vô tình xóa mất:
```ruby
# spec/graphql/schema_limits_spec.rb

require "rails_helper"

RSpec.describe GraphqlSampleSchema do
  it "chặn query lồng quá sâu" do
    deep = "{ users { nodes { posts { author { posts { author { posts { author { posts { author { name } } } } } } } } } } }"
    result = execute_graphql(deep)

    expect(result["errors"].map { |e| e["message"] }).to include(a_string_matching(/exceeds max depth/))
  end

  it "chặn query quá nặng" do
    wide = "{ " + (1..5).map { |i| "a#{i}: users(first: 50) { nodes { posts { title } } }" }.join(" ") + " }"
    result = execute_graphql(wide)

    expect(result["errors"].first["message"]).to match(/exceeds max complexity/)
  end
end
```

#### Request spec
Cuối cùng, vài test đi qua HTTP thật để chắc chắn controller đọc token từ header đúng:
```ruby
# spec/requests/graphql_spec.rb

require "rails_helper"

RSpec.describe "POST /graphql", type: :request do
  let(:user) { User.create!(name: "Nolan", email: "nolan@example.com", password: "password") }

  def post_graphql(query, headers: {})
    post "/graphql", params: { query: }, headers:, as: :json
    response.parsed_body
  end

  it "đọc token từ header Authorization" do
    body = post_graphql("{ me { name } }", headers: { "Authorization" => "Bearer #{user.api_token}" })

    expect(body.dig("data", "me", "name")).to eq("Nolan")
  end

  it "token sai thì me là null" do
    body = post_graphql("{ me { name } }", headers: { "Authorization" => "Bearer wrong" })

    expect(body.dig("data", "me")).to be_nil
  end

  it "đăng nhập bằng signIn" do
    user
    body = post_graphql('mutation { signIn(input: { email: "nolan@example.com", password: "password" }) { token } }')

    expect(body.dig("data", "signIn", "token")).to eq(user.api_token)
  end
end
```
File <mark>rails_helper.rb</mark> do generator tạo ra để comment dòng <mark>infer_spec_type_from_file_location!</mark>, nên RSpec không tự đoán type từ thư mục <mark>spec/requests</mark>. Phải ghi rõ <mark>type: :request</mark>, nếu không sẽ gặp lỗi <mark>undefined method 'post'</mark>.

#### Chạy
```sh
bundle exec rspec --format documentation
```
```text
Mutations::CreatePost
  tạo post cho user đang đăng nhập
  báo lỗi khi chưa đăng nhập
  trả lỗi validate trong field errors
  trigger subscription postCreated

Mutations::UpdatePost
  chủ post sửa được
  người khác không sửa được
  báo lỗi khi không tìm thấy post

Query users
  trả về user theo trang
  không bị N+1 khi lấy posts

GraphqlSampleSchema
  chặn query lồng quá sâu
  chặn query quá nặng

Types::UserType
  chính chủ xem được email
  người khác không xem được email

POST /graphql
  đọc token từ header Authorization
  token sai thì me là null
  đăng nhập bằng signIn

Finished in 0.07436 seconds (files took 0.34828 seconds to load)
16 examples, 0 failures
```
16 test chạy chưa tới 0.1 giây, vì phần lớn gọi thẳng schema, không qua HTTP.

Bài tiếp theo sẽ quay lại phần schema, với những loại type mà chúng ta chưa dùng tới: Enum, Interface, Union, Input Object và Scalar.
