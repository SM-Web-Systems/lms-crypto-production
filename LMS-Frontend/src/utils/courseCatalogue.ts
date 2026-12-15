/**
 * Course data synced from smwebsystems.com/courses (2026-08-26).
 * Source of truth: SM-Web-System-Production/sm-web-systems-website/app/courses/data.ts
 */
export const LEARNING_PATHS = [
  {
    name: 'Introduction to Autonomous Robotics with Arduino Hands-On',
    level: 'Beginner',
    format: 'Cohort-based',
    description:
      'Learn the foundations of autonomous robotics using Arduino through hands-on practical sessions and guided experimentation.',
    href: 'https://smwebsystems.com/courses/introduction-to-autonomous-robotics-arduino',
  },
  {
    name: 'Introduction to Electronics',
    level: 'Beginner',
    format: 'Self-paced',
    description:
      'Build foundational electronics knowledge for makers, robotics learners, and hardware-focused builders.',
    href: 'https://smwebsystems.com/courses/introduction-to-electronics',
  },
  {
    name: 'Stellar: The Vibe-Coding Crash Course',
    level: 'Beginner to Intermediate',
    format: 'Crash course',
    description:
      'A fast-track crash course for builders who want to start creating on Stellar using modern AI-assisted workflows.',
    href: 'https://smwebsystems.com/courses/stellar-vibe-coding-crash-course',
  },
  {
    name: 'Blockchain-Vibe-Coding: Stellar From Zero to dApp',
    level: 'Intermediate',
    format: 'Multi-module',
    description:
      'Go from first principles to building a full Stellar dApp with AI-assisted development, wallet integration, and production-minded workflows.',
    href: 'https://smwebsystems.com/courses/blockchain-vibe-coding-stellar-zero-to-dapp',
  },
  {
    name: 'Ethereum From Zero to Smart Contracts',
    level: 'Beginner to Intermediate',
    format: 'Crash course',
    description:
      'Learn Ethereum fundamentals and build toward smart contract development from the ground up.',
    href: 'https://smwebsystems.com/courses/eth-crash-course',
  },
  {
    name: 'Vibe Hack 101 — Learn How to Win Hackathons',
    level: 'Beginner to Intermediate',
    format: 'Workshop series',
    description:
      'Learn how to approach hackathons strategically, build quickly, collaborate effectively, and improve your chances of winning.',
    href: 'https://smwebsystems.com/courses/vibe-hack-101',
  },
  {
    name: 'Build on Stellar — Soroban Crash Course',
    level: 'Intermediate',
    format: 'Crash course',
    description:
      'Learn Soroban fundamentals and start building smart contracts in the Stellar ecosystem.',
    href: 'https://smwebsystems.com/courses/soroban-crash-course',
  },
  {
    name: 'Rust Crash Course — Programming Basics: Web3 & Smart Contract Development',
    level: 'Beginner',
    format: 'Crash course',
    description:
      'Learn Rust fundamentals through a practical course designed for future Web3 and smart contract developers.',
    href: 'https://smwebsystems.com/courses/rust-crash-course',
  },
  {
    name: 'Build on Stellar',
    level: 'Beginner',
    format: 'Multi-playlist',
    description:
      'A foundational Stellar learning track covering blockchain basics, Stellar consensus, and the core Stellar technology stack.',
    href: 'https://smwebsystems.com/courses/build-on-stellar',
  },
] as const;

export function catalogueCourseSlug(course: (typeof LEARNING_PATHS)[number]) {
  return course.href.slice(course.href.lastIndexOf('/') + 1);
}

export function catalogueCourse(slug: string | null) {
  return LEARNING_PATHS.find(course => catalogueCourseSlug(course) === slug);
}
