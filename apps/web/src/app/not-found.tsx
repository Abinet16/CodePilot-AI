import Result from "antd/es/result";
import Link from "next/link";

/** Unknown pages, and anything the user cannot see: the API reports both the same way. */
export default function NotFound() {
  return (
    <Result
      status="404"
      title={<h1 className="m-0 text-2xl font-semibold">Not found</h1>}
      subTitle="This page does not exist, or you do not have access to it on GitHub."
      extra={<Link href="/">Go to the dashboard</Link>}
    />
  );
}
