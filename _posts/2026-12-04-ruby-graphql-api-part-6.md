---
layout: post
title:  "265. Making api with GraphQL (Authentication & Authorization)."
date:   2026-12-04 14:02:00 +0700
author: thach
categories: [Coding]
tags: [Ruby, Rails]
image: assets/images/post_061/graphql.jpg
series: ruby-graphql-api
---
Tới giờ API của chúng ta ai gọi cũng được: ai cũng tạo post, ai cũng sửa user. Bài này sẽ thêm 2 thứ:
- **Authentication**: biết ai đang gọi API.
- **Authorization**: biết người đó được làm gì.

#### Chuẩn bị
Để đơn giản, tôi dùng token lưu trong database, đăng nhập bằng email và mật khẩu. Thực tế có thể thay bằng JWT, Devise... cách gắn vào GraphQL vẫn giống như bên dưới.
```sh
bundle add bcrypt
rails g migration AddAuthToUsers password_digest:string api_token:string:uniq
rails db:migrate
```
```ruby
# app/models/user.rb

class User < ApplicationRecord
  has_secure_password
  has_secure_token :api_token

  has_many :posts

  normalizes :email, with: ->(email) { email.strip.downcase }

  validates :name, presence: true
  validates :email, presence: true, uniqueness: true
end
```
- <mark>has_secure_password</mark>: mã hóa mật khẩu vào cột <mark>password_digest</mark>, cần gem <mark>bcrypt</mark>.
- <mark>has_secure_token</mark>: tự sinh một chuỗi ngẫu nhiên vào cột <mark>api_token</mark> khi tạo user.

Nhớ thêm argument <mark>password</mark> vào mutation <mark>createUser</mark> ở bài 3, vì giờ user bắt buộc phải có mật khẩu.

#### Đăng nhập
Một mutation nhận email, mật khẩu và trả về token.
```ruby
# app/graphql/mutations/sign_in.rb

module Mutations
  class SignIn < BaseMutation
    argument :email, String
    argument :password, String

    field :token, String
    field :user, Types::UserType
    field :errors, [String], null: false

    def resolve(email:, password:)
      user = User.authenticate_by(email:, password:)

      if user
        { token: user.api_token, user:, errors: [] }
      else
        { token: nil, user: nil, errors: ["Email hoặc mật khẩu không đúng"] }
      end
    end
  end
end
```
```ruby
# app/graphql/types/mutation_type.rb

field :sign_in, mutation: Mutations::SignIn
```
<mark>authenticate_by</mark> có từ Rails 7.1, nó luôn so sánh mật khẩu kể cả khi không tìm thấy email, tránh việc kẻ xấu đo thời gian phản hồi để đoán email nào có tồn tại.
```graphql
mutation {
  signIn(input: { email: "nolan@example.com", password: "password" }) {
    token
    user { name }
    errors
  }
}
```
```json
{
  "data": {
    "signIn": {
      "token": "xV685efyWUjURkqhfiPSbNHi",
      "user": { "name": "Nolan" },
      "errors": []
    }
  }
}
```

#### Đưa current_user vào context
Client gửi token qua header <mark>Authorization: Bearer &lt;token&gt;</mark>. Ở <mark>GraphqlController</mark>, tìm user theo token rồi đưa vào <mark>context</mark>. Từ đây, resolver nào cũng lấy được bằng <mark>context[:current_user]</mark>.
```ruby
# app/controllers/graphql_controller.rb

def execute
  # ...
  context = {
    current_user: current_user
  }
  result = GraphqlSampleSchema.execute(query, variables:, context:, operation_name:)
  render json: result
end

private

# Authorization: Bearer <token>
def current_user
  token = request.authorization.to_s.delete_prefix("Bearer ").presence
  User.find_by(api_token: token) if token
end
```
Để ý là ở đây tôi **không** trả lỗi khi không có token. Với GraphQL chỉ có một endpoint, có query cần đăng nhập, có query không (như <mark>signIn</mark>), nên việc chặn sẽ làm ở từng field, từng mutation.

Thêm query <mark>me</mark> để FE lấy thông tin user đang đăng nhập:
```ruby
# app/graphql/types/query_type.rb

field :me, Types::UserType, description: "User đang đăng nhập"

def me
  context[:current_user]
end
```
```sh
curl -X POST http://localhost:3000/graphql \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer xV685efyWUjURkqhfiPSbNHi" \
  -d '{"query": "{ me { name email } }"}'
```
```json
{ "data": { "me": { "name": "Nolan", "email": "nolan@example.com" } } }
```
Token sai hoặc không có token thì <mark>me</mark> trả về <mark>null</mark>.

#### Bắt buộc đăng nhập: ready?
Mutation có 2 hook chạy trước <mark>resolve</mark>:
- <mark>ready?</mark>: chạy trước, chưa load gì, hợp để kiểm tra **đã đăng nhập chưa**.
- <mark>authorized?</mark>: chạy sau, hợp để kiểm tra **có quyền với record này không**.

Tạo một base class cho những mutation cần đăng nhập:
```ruby
# app/graphql/mutations/authenticated_mutation.rb

module Mutations
  # mutation nào cần đăng nhập thì kế thừa class này
  class AuthenticatedMutation < BaseMutation
    def ready?(**args)
      unless context[:current_user]
        raise GraphQL::ExecutionError.new("Bạn cần đăng nhập", extensions: { code: "UNAUTHENTICATED" })
      end

      super
    end

    def current_user
      context[:current_user]
    end
  end
end
```
<mark>extensions</mark> là chỗ để thêm thông tin vào lỗi. GraphQL không có HTTP status code như REST (response gần như luôn là 200), nên FE sẽ dựa vào <mark>code</mark> để xử lý, ví dụ gặp <mark>UNAUTHENTICATED</mark> thì chuyển về trang đăng nhập.

Sửa <mark>CreatePost</mark> ở bài trước: kế thừa <mark>AuthenticatedMutation</mark>, và bỏ argument <mark>user_id</mark>, vì post phải thuộc về người đang đăng nhập chứ không phải do client tự chọn.
```ruby
# app/graphql/mutations/create_post.rb

module Mutations
  class CreatePost < AuthenticatedMutation
    argument :title, String
    argument :body, String, required: false

    field :post, Types::PostType
    field :errors, [String], null: false

    def resolve(**attributes)
      post = current_user.posts.new(attributes)

      if post.save
        GraphqlSampleSchema.subscriptions.trigger(:post_created, { user_id: post.user_id }, post)
        { post:, errors: [] }
      else
        { post: nil, errors: post.errors.full_messages }
      end
    end
  end
end
```
Gọi mà không có token:
```json
{
  "errors": [
    {
      "message": "Bạn cần đăng nhập",
      "path": ["createPost"],
      "extensions": { "code": "UNAUTHENTICATED" }
    }
  ],
  "data": { "createPost": null }
}
```

#### Kiểm tra quyền: authorized?
Mutation sửa post, chỉ chủ của post mới được sửa:
```ruby
# app/graphql/mutations/update_post.rb

module Mutations
  class UpdatePost < AuthenticatedMutation
    argument :id, ID
    argument :title, String, required: false
    argument :body, String, required: false

    field :post, Types::PostType
    field :errors, [String], null: false

    # chạy sau ready?, trước resolve
    def authorized?(id:, **)
      @post = Post.find(id)

      unless @post.user_id == current_user.id
        raise GraphQL::ExecutionError.new("Bạn không có quyền sửa post này", extensions: { code: "FORBIDDEN" })
      end

      super
    end

    def resolve(id:, **attributes)
      if @post.update(attributes)
        { post: @post, errors: [] }
      else
        { post: nil, errors: @post.errors.full_messages }
      end
    end
  end
end
```
```ruby
# app/graphql/types/mutation_type.rb

field :update_post, mutation: Mutations::UpdatePost
```
Đăng nhập bằng Nolan rồi sửa post của Messi:
```json
{
  "errors": [
    {
      "message": "Bạn không có quyền sửa post này",
      "path": ["updatePost"],
      "extensions": { "code": "FORBIDDEN" }
    }
  ],
  "data": { "updatePost": null }
}
```
Còn sửa post của chính mình thì bình thường. Nếu id không tồn tại thì <mark>Post.find</mark> raise <mark>RecordNotFound</mark>, và <mark>rescue_from</mark> ở bài 3 sẽ trả về lỗi <mark>Record not found</mark>.

Nếu dự án đã dùng <mark>Pundit</mark> hay <mark>ActionPolicy</mark> thì cứ gọi policy trong <mark>authorized?</mark>, không cần viết logic so sánh như trên.

#### Ẩn field theo quyền
Với GraphQL, client tự chọn field, nên rất dễ lộ dữ liệu không ngờ tới. Ví dụ ai cũng có thể lấy email của tất cả user qua query <mark>users</mark>. Cách đơn giản nhất là kiểm tra ngay trong resolver của field:
```ruby
# app/graphql/types/user_type.rb

field :email, String

# chỉ chính chủ mới xem được email
def email
  object.email if object == context[:current_user]
end
```
```graphql
{
  users {
    nodes { name email }
  }
}
```
```json
{
  "data": {
    "users": {
      "nodes": [
        { "name": "Nolan", "email": "nolan@example.com" },
        { "name": "Messi", "email": null },
        { "name": "Ronaldo", "email": null }
      ]
    }
  }
}
```
Cẩn thận với những field gián tiếp. Field <mark>displayName</mark> ở bài 2 trả về <mark>"Nolan &lt;nolan@example.com&gt;"</mark>, tức là vẫn lộ email. Tôi đã sửa nó chỉ còn trả về tên.

Ngoài ra gem còn có <mark>self.authorized?(object, context)</mark> ở cấp **type**. Ví dụ đặt trong <mark>PostType</mark>, trả về <mark>false</mark> thì post đó sẽ thành <mark>null</mark> ở mọi nơi nó xuất hiện, không cần kiểm tra ở từng query.

#### Websocket
Subscription ở bài trước đi qua websocket, không qua <mark>GraphqlController</mark>, nên phải xác thực riêng. Trình duyệt không cho gắn header khi mở websocket, nên token thường được truyền qua query string:
```ruby
# app/channels/application_cable/connection.rb

module ApplicationCable
  class Connection < ActionCable::Connection::Base
    identified_by :current_user

    # ws://localhost:3000/cable?token=<token>
    def connect
      self.current_user = User.find_by(api_token: request.params[:token]) if request.params[:token].present?
    end
  end
end
```
Và thêm <mark>current_user</mark> vào context trong <mark>GraphqlChannel</mark>:
```ruby
# app/channels/graphql_channel.rb

context: { channel: self, current_user: current_user }
```
Giờ trong subscription cũng có <mark>context[:current_user]</mark> để kiểm tra quyền trong method <mark>subscribe</mark>. Nếu muốn từ chối luôn kết nối không có token thì gọi <mark>reject_unauthorized_connection</mark> trong <mark>connect</mark>.

#### Tóm lại
- Controller (và Connection với websocket) chỉ làm một việc: tìm <mark>current_user</mark> và đưa vào <mark>context</mark>.
- <mark>ready?</mark>: chặn khi chưa đăng nhập.
- <mark>authorized?</mark>: chặn khi không có quyền với record.
- Field nhạy cảm thì kiểm tra trong resolver của field, hoặc <mark>self.authorized?</mark> ở type.
- Trả lỗi kèm <mark>extensions: { code: ... }</mark> để FE xử lý.

Bài tiếp theo: bảo vệ API khỏi những câu query quá nặng.
