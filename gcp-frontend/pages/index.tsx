import { basePath } from "@/next.config";
import SpkAlert from "@/shared/@spk-reusable-components/reusable-uielements/spk-alert";
import SpkButton from "@/shared/@spk-reusable-components/reusable-uielements/spk-button";
import Seo from "@/shared/layouts-components/seo/seo";
import Link from "next/link";
import Image from "next/image";
import { useRouter } from "next/router";
import React, { Fragment, useEffect, useState } from "react";
import { Card, Col, Form, Nav, Tab } from "react-bootstrap";

const Page = () => {
  const [passwordshow1, setpasswordshow1] = useState(false);
  const [err, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [checkingSession, setCheckingSession] = useState(true);

  const [data, setData] = useState({
    email: "admin@dunn.com",
    password: "supersecret",
  });

  const { email, password } = data;

  const router = useRouter();
  const RouteChange = () => {
    router.push("/brand-select");
  };

  const changeHandler = (e: any) => {
    setData({ ...data, [e.target.name]: e.target.value });
    setError("");
  };

  const API_BASE = (process.env.NEXT_PUBLIC_API_BASE_URL ?? "").replace(
    /\/+$/,
    "",
  );
  const withBase = (path: string) => (API_BASE ? `${API_BASE}${path}` : path);

  // If already logged in, redirect immediately
  useEffect(() => {
    let cancelled = false;

    (async () => {
      try {
        const res = await fetch(withBase("/api/auth/me"), {
          method: "GET",
          credentials: "include",
        });

        if (!cancelled && res.ok) {
          // Check if brand is already selected
          const selectedBrand = localStorage.getItem("selectedBrand");
          if (selectedBrand) {
            router.replace("/app/analytics");
          } else {
            router.replace("/brand-select");
          }
          return;
        }
      } catch {
        // ignore
      } finally {
        if (!cancelled) setCheckingSession(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [API_BASE, router]);

  async function loginWithBackend(e?: { preventDefault: () => void }) {
    e?.preventDefault();
    setError("");
    setLoading(true);

    try {
      const res = await fetch(withBase("/api/auth/login"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include", // IMPORTANT: receive cookie
        body: JSON.stringify({
          email: data.email.trim().toLowerCase(),
          password: data.password,
        }),
      });

      const payload = await res.json().catch(() => ({}));

      if (!res.ok) {
        setError(payload?.error || "Login failed");
        return;
      }

      // success -> backend set cookie
      RouteChange();
    } catch (e: any) {
      setError(e?.message || "Network error");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    document.querySelector("body")?.classList.add("authentication-background");
    return () => {
      document
        .querySelector("body")
        ?.classList.remove("authentication-background");
    };
  }, []);

  // Prevent login form flicker while we verify session
  if (checkingSession) return null;

  return (
    <Fragment>
      <Seo title="Login" />
      <div className="container">
        <div className="row justify-content-center align-items-center authentication authentication-basic h-100 pt-3">
          <Col xxl={4} xl={5} lg={5} md={6} sm={8} className="col-12">
            <div className="mb-3 d-flex justify-content-center">
              <Link href="#!">
                <Image
                  src={`${
                    process.env.NODE_ENV === "production" ? basePath : ""
                  }/assets/images/brand-logos/desktop-white.png`}
                  alt="logo"
                  className="desktop-logo"
                  width={150}
                  height={40}
                />
              </Link>
            </div>

            <Card className="custom-card my-4">
              <Tab.Container id="left-tabs-example" defaultActiveKey="basic">
                <Nav
                  variant="pills"
                  className="justify-content-center authentication-tabs"
                >
                  <Nav.Item>
                    <Nav.Link eventKey="basic">
                      <Image
                        src={`${
                          process.env.NODE_ENV === "production" ? basePath : ""
                        }/assets/images/brand-logos/nextjs.png`}
                        alt="logo"
                        className="avatar avatar-sm"
                        width={30}
                        height={30}
                      />
                    </Nav.Link>
                  </Nav.Item>
                </Nav>

                <Tab.Content className="">
                  <Tab.Pane eventKey="basic" className="border-0">
                    <Card.Body className="">
                      <p className="h5 mb-2 text-center">Sign In</p>
                      <div className="text-center my-3 authentication-barrier"></div>

                      <Form onSubmit={loginWithBackend}>
                        <div className="row gy-3">
                          {err && <SpkAlert variant="danger">{err}</SpkAlert>}

                          <Col xl={12}>
                            <Form.Label
                              htmlFor="signin-username"
                              className="text-default"
                            >
                              Email
                            </Form.Label>
                            <Form.Control
                              type="email"
                              name="email"
                              id="email"
                              placeholder="you@company.com"
                              value={email}
                              onChange={changeHandler}
                              autoComplete="email"
                            />
                          </Col>

                          <div className="col-xl-12 mb-2">
                            <Form.Label
                              htmlFor="signin-password"
                              className="text-default d-block"
                            >
                              Password
                              <Link href="#!" className="float-end text-danger">
                                Forget password ?
                              </Link>
                            </Form.Label>

                            <div className="position-relative">
                              <Form.Control
                                name="password"
                                type={passwordshow1 ? "text" : "password"}
                                value={password}
                                onChange={changeHandler}
                                className="create-password-input"
                                id="signin-password"
                                placeholder="password"
                                autoComplete="current-password"
                              />
                              <Link
                                href="#!"
                                className="show-password-button text-muted"
                                id="button-addon2"
                                onClick={(e) => {
                                  e.preventDefault();
                                  setpasswordshow1(!passwordshow1);
                                }}
                              >
                                <i
                                  className={`${
                                    passwordshow1
                                      ? "ri-eye-line"
                                      : "ri-eye-off-line"
                                  } align-middle`}
                                ></i>
                              </Link>
                            </div>

                            <div className="mt-2">
                              <div className="form-check">
                                <input
                                  className="form-check-input"
                                  type="checkbox"
                                  value=""
                                  id="defaultCheck1"
                                />
                                <label
                                  className="form-check-label text-muted fw-normal"
                                  htmlFor="defaultCheck1"
                                >
                                  Remember password ?
                                </label>
                              </div>
                            </div>
                          </div>
                        </div>

                        <div className="d-grid mt-4">
                          <SpkButton
                            Buttonvariant="primary"
                            Buttontype="submit"
                            Customclass="btn btn-primary"
                          >
                            {loading ? "Signing in..." : "Sign In"}
                          </SpkButton>
                        </div>
                      </Form>

                      <div className="text-center">
                        <p className="text-muted mt-3 mb-0">
                          Dont have an account?{" "}
                          <Link href="/" className="text-primary">
                            Sign Up
                          </Link>
                        </p>
                      </div>
                    </Card.Body>
                  </Tab.Pane>
                </Tab.Content>
              </Tab.Container>
            </Card>
          </Col>
        </div>
      </div>
    </Fragment>
  );
};

export default Page;
